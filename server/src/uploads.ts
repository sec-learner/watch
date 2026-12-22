import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { Upload } from "../../shared/protocol.ts";
import { cleanText, type Session } from "./auth.ts";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { HttpError } from "./errors.ts";

interface Row {
	id: string;
	uid: string;
	name: string;
	ext: string;
	size: number;
	done: number;
	created: number;
	expires: number | null;
}

const q = {
	get: db.prepare("SELECT * FROM uploads WHERE id = ?"),
	add: db.prepare("INSERT INTO uploads (id, uid, name, ext, size, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)"),
	done: db.prepare("UPDATE uploads SET done = 1, expires = ? WHERE id = ?"),
	mine: db.prepare("SELECT * FROM uploads WHERE uid = ? AND done = 1 AND ext != 'vtt' ORDER BY created DESC"),
	drop: db.prepare("DELETE FROM uploads WHERE id = ?"),
	old: db.prepare("SELECT * FROM uploads WHERE expires < ?"),
	used: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM uploads WHERE uid = ?"),
	total: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM uploads"),
};
const EXTS = ["mp4", "m4v", "webm", "mov", "mkv", "mp3", "m4a"];
const HOUR = 3_600_000;

const partPath = (r: Row) => path.join(config.mediaDir, `${r.id}.part`);
const finalPath = (r: Row) => path.join(config.mediaDir, `${r.id}.${r.ext}`);
const busy = new Set<string>();

const toUpload = (r: Row): Upload => ({
	id: r.id,
	name: r.name,
	size: r.size,
	url: `${config.mediaBase || config.publicUrl}/media/${r.id}.${r.ext}`,
	created: r.created,
	expires: r.expires,
});

function mine(s: Session, id: string): Row {
	const r = q.get.get(id) as unknown as Row | undefined;
	if (!r || r.uid !== s.uid) throw new HttpError(404, "Upload not found.");
	return r;
}

function reserve(s: Session, name: string, ext: string, size: number, expires: number): Row {
	const sum = (st: typeof q.used, ...a: string[]) => (st.get(...a) as { n: number }).n;
	if (sum(q.used, s.uid) + size > config.quota)
		throw new HttpError(413, "Your storage is full. Delete some videos from your library first.");
	if (sum(q.total) + size > config.storageCap) throw new HttpError(507, "The server is out of video storage.");
	const id = crypto.randomBytes(12).toString("hex");
	q.add.run(id, s.uid, name, ext, size, Date.now(), expires);
	return q.get.get(id) as unknown as Row;
}

export function start(s: Session, body: { name?: unknown; size?: unknown }): { id: string } {
	const name = cleanText(body.name, 150);
	const ext = path.extname(name).slice(1).toLowerCase();
	const size = Number(body.size);
	if (!EXTS.includes(ext)) throw new HttpError(400, `Allowed files: ${EXTS.join(", ")}.`);
	if (!Number.isSafeInteger(size) || size < 100) throw new HttpError(400, "That file is empty.");
	if (size > config.maxUpload)
		throw new HttpError(413, `Files can be at most ${Math.floor(config.maxUpload / 1024 ** 2)} MB.`);
	const r = reserve(s, name, ext, size, Date.now() + 24 * HOUR);
	fs.writeFileSync(partPath(r), "");
	return { id: r.id };
}

export async function offset(s: Session, id: string): Promise<number> {
	const r = mine(s, id);
	return r.done ? r.size : (await fsp.stat(partPath(r))).size;
}

/** Appends one chunk. The client may ask for the offset and continue after a dropped connection. */
export async function append(
	s: Session,
	id: string,
	at: number,
	body: Readable,
): Promise<{ offset: number; upload?: Upload }> {
	const r = mine(s, id);
	if (r.done) return { offset: r.size, upload: toUpload(r) };
	if (busy.has(id)) throw new HttpError(409, "This upload is already receiving data.");
	busy.add(id);
	try {
		const have = (await fsp.stat(partPath(r))).size;
		if (at !== have) throw new HttpError(409, "Wrong offset.");
		let got = 0;
		await pipeline(
			body,
			async function* (src) {
				for await (const c of src) {
					got += c.length;
					if (got > config.chunk || have + got > r.size) throw new HttpError(413, "Too much data.");
					yield c;
				}
			},
			fs.createWriteStream(partPath(r), { flags: "a" }),
		);
		if (have + got < r.size) return { offset: have + got };
		if (!(await looksLikeMedia(partPath(r)))) {
			await remove(r);
			throw new HttpError(400, "That file is not a video.");
		}
		await fsp.rename(partPath(r), finalPath(r));
		q.done.run(s.user_id ? null : Date.now() + config.guestUploadHours * HOUR, id);
		return { offset: r.size, upload: toUpload({ ...r, done: 1 }) };
	} finally {
		busy.delete(id);
	}
}

/** Looks at the first bytes, so that renamed files of another type are refused. */
async function looksLikeMedia(file: string): Promise<boolean> {
	const f = await fsp.open(file);
	try {
		const b = Buffer.alloc(12);
		await f.read(b, 0, 12, 0);
		const box = b.toString("latin1", 4, 8);
		return (
			["ftyp", "moov", "mdat", "wide", "free"].includes(box) ||
			b.readUInt32BE(0) === 0x1a45dfa3 ||
			b.toString("latin1", 0, 3) === "ID3" ||
			b.readUInt16BE(0) >= 0xffe0
		);
	} finally {
		await f.close();
	}
}

export function toVtt(text: string): string {
	const t = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
	const body = t.startsWith("WEBVTT") ? t : `WEBVTT\n\n${t.replace(/(\d\d:\d\d:\d\d),(\d{3})/g, "$1.$2")}`;
	if (!/\d\d:\d\d[.,]\d{3} --> /.test(body)) throw new HttpError(400, "That is not a .srt or .vtt subtitle file.");
	return `${body}\n`;
}

export async function subtitles(s: Session, text: string): Promise<{ url: string }> {
	const vtt = toVtt(text);
	const r = reserve(s, "subtitles", "vtt", Buffer.byteLength(vtt), Date.now() + 7 * 24 * HOUR);
	await fsp.writeFile(finalPath(r), vtt);
	q.done.run(r.expires, r.id);
	return { url: toUpload(r).url };
}

export const library = (s: Session): Upload[] => (q.mine.all(s.uid) as unknown as Row[]).map(toUpload);

async function remove(r: Row): Promise<void> {
	await Promise.all([fsp.rm(partPath(r), { force: true }), fsp.rm(finalPath(r), { force: true })]);
	q.drop.run(r.id);
}

export const destroy = (s: Session, id: string): Promise<void> => remove(mine(s, id));

export async function purgeUploads(): Promise<void> {
	for (const r of q.old.all(Date.now()) as unknown as Row[]) if (!busy.has(r.id)) await remove(r);
}
