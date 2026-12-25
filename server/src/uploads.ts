import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { Media, Upload, UploadState } from "../../shared/protocol.ts";
import { cleanText, type Session } from "./auth.ts";
import { config } from "./config.ts";
import { CONVERTED, canConvert, enough, headStart, needsConversion, type Progress, thumbnail, toStream } from "./convert.ts";
import { db } from "./db.ts";
import { HttpError } from "./errors.ts";
import { isOwnMedia } from "./media.ts";

interface Row {
	id: string;
	uid: string;
	name: string;
	ext: string;
	size: number;
	/** 0 still arriving, 1 ready, 2 waiting for or in conversion. */
	done: number;
	created: number;
	expires: number | null;
	/** 0 not made yet, 1 there, 2 not possible. */
	thumb: number;
}

const q = {
	get: db.prepare("SELECT * FROM uploads WHERE id = ?"),
	add: db.prepare("INSERT INTO uploads (id, uid, name, ext, size, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)"),
	done: db.prepare("UPDATE uploads SET done = 1, expires = ? WHERE id = ?"),
	convert: db.prepare("UPDATE uploads SET done = 2 WHERE id = ?"),
	converted: db.prepare("UPDATE uploads SET done = 1, ext = 'm3u8', size = ?, expires = ? WHERE id = ?"),
	waiting: db.prepare("SELECT * FROM uploads WHERE done = 2 ORDER BY created"),
	mine: db.prepare("SELECT * FROM uploads WHERE uid = ? AND done = 1 AND ext != 'vtt' ORDER BY created DESC"),
	drop: db.prepare("DELETE FROM uploads WHERE id = ?"),
	thumb: db.prepare("UPDATE uploads SET thumb = ? WHERE id = ?"),
	noThumb: db.prepare("SELECT * FROM uploads WHERE thumb = 0 AND done = 1 AND ext != 'vtt'"),
	old: db.prepare("SELECT * FROM uploads WHERE expires < ?"),
	used: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM uploads WHERE uid = ?"),
	guest: db.prepare("SELECT * FROM uploads WHERE uid = ? ORDER BY created"),
	claim: db.prepare("UPDATE uploads SET uid = ?, expires = ? WHERE id = ?"),
	total: db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM uploads"),
};
const PLAYABLE = ["mp4", "m4v", "webm", "mov", "mkv", "mp3", "m4a"];
const HOUR = 3_600_000;

const partPath = (r: Row) => path.join(config.mediaDir, `${r.id}.part`);
const finalPath = (r: Row) => path.join(config.mediaDir, `${r.id}.${r.ext}`);
/** A converted video is a playlist (.m3u8) next to the video itself (.m4s). */
const streamPath = (r: Row) => path.join(config.mediaDir, r.id);
const busy = new Set<string>();

const mediaUrl = (file: string) => `${config.mediaBase || config.publicUrl}/media/${file}`;
const toUpload = (r: Row): Upload => ({
	id: r.id,
	name: r.name,
	size: r.size,
	url: mediaUrl(`${r.id}.${r.ext}`),
	created: r.created,
	expires: r.expires,
	thumb: r.thumb === 1 ? mediaUrl(`${r.id}.jpg`) : undefined,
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

export async function start(s: Session, body: { name?: unknown; size?: unknown }): Promise<{ id: string }> {
	const name = cleanText(body.name, 150);
	const ext = path.extname(name).slice(1).toLowerCase();
	const size = Number(body.size);
	const allowed = (await canConvert) ? [...new Set([...PLAYABLE, ...CONVERTED])] : PLAYABLE;
	if (!allowed.includes(ext)) throw new HttpError(400, `Allowed files: ${allowed.join(", ")}.`);
	if (!Number.isSafeInteger(size) || size < 100) throw new HttpError(400, "That file is empty.");
	if (size > config.maxUpload)
		throw new HttpError(413, `Files can be at most ${Math.floor(config.maxUpload / 1024 ** 2)} MB.`);
	const r = reserve(s, name, ext, size, Date.now() + 24 * HOUR);
	fs.writeFileSync(partPath(r), "");
	return { id: r.id };
}

const failed = new Map<string, { uid: string; error: HttpError }>();

export async function status(s: Session, id: string): Promise<UploadState> {
	const f = failed.get(id);
	if (f?.uid === s.uid) throw f.error;
	return state(mine(s, id));
}

async function state(r: Row): Promise<UploadState> {
	if (r.done === 1) return { offset: r.size, upload: toUpload(r) };
	if (r.done === 2) {
		const p = progress.get(r.id);
		return {
			offset: r.size,
			converting: p ? Math.min(0.99, p.ready / headStart(p, 0)) : 0,
			// Enough is ready to start watching. The rest follows.
			...(p && enough(p, 0) ? { upload: toUpload({ ...r, ext: "m3u8" }) } : {}),
		};
	}
	return { offset: (await fsp.stat(partPath(r))).size };
}

function rowOf(url: string): Row | undefined {
	const id = isOwnMedia(url) && /\/([0-9a-f-]{24,36})\.\w+$/.exec(url)?.[1];
	return id ? (q.get.get(id) as unknown as Row | undefined) : undefined;
}
/** The picture of one of our own videos. */
export function thumbOf(url: string): string | undefined {
	const r = rowOf(url);
	return r && toUpload(r).thumb;
}
/** One of our own videos behind a copied link, with the name it was uploaded with. */
export function byLink(url: string): Media | undefined {
	const r = rowOf(url);
	if (!r || !r.done || r.ext === "vtt") return undefined;
	const u = toUpload(r);
	return { kind: u.url.endsWith(".m3u8") ? "hls" : "file", ref: u.url, title: u.name, thumb: u.thumb };
}

/** Takes a picture out of a video that has arrived. */
async function makeThumb(r: Row): Promise<void> {
	const converted = r.ext === "m3u8";
	const file = [`${streamPath(r)}_0.m4s`, `${streamPath(r)}.m4s`].find(f => fs.existsSync(f));
	const made = await thumbnail(converted ? (file ?? "") : finalPath(r), converted ? "m4s" : r.ext, streamPath(r));
	q.thumb.run(made ? 1 : 2, r.id);
	// Deleted meanwhile: nothing would ever remove the picture.
	if (made && !q.get.get(r.id)) await fsp.rm(`${streamPath(r)}.jpg`, { force: true });
}

/** For videos that were uploaded before there were pictures. */
export async function missingThumbs(): Promise<void> {
	for (const r of q.noThumb.all() as unknown as Row[]) await makeThumb(r);
}

/** How far the conversion of one of our own videos is. Null when it is complete, or not ours. */
export function converting(url: string): Progress | null {
	const id = isOwnMedia(url) && /\/([0-9a-f]{24})\.m3u8$/.exec(url)?.[1];
	if (!id || (q.get.get(id) as unknown as Row | undefined)?.done !== 2) return null;
	return progress.get(id) ?? { ready: 0, length: 0, speed: 0 };
}

// ---- other formats, one file at a time ----
const progress = new Map<string, Progress>();
const cancelled = new Set<string>();
let current: { id: string; process?: ChildProcess } | null = null;

async function convertWaiting(): Promise<void> {
	if (current) return;
	for (;;) {
		const r = q.waiting.get() as unknown as Row | undefined;
		if (!r) return;
		current = { id: r.id };
		const from = finalPath(r);
		const to = streamPath(r);
		try {
			await makeThumb(r);
			await toStream(from, r.ext, to, p => progress.set(r.id, p), p => {
				if (current) current.process = p;
				if (cancelled.has(r.id)) p.kill("SIGKILL");
			});
			if (cancelled.has(r.id)) throw new Error("cancelled");
			const videos = (await filesOf(r)).filter(f => f.endsWith(".m4s"));
			const size = (await Promise.all(videos.map(f => fsp.stat(f)))).reduce((n, s) => n + s.size, 0);
			q.converted.run(size, keepUntil(r.uid), r.id);
			await fsp.rm(from, { force: true });
		} catch (e) {
			if (!cancelled.has(r.id)) {
				if (!(e instanceof HttpError)) console.error(e);
				const error = e instanceof HttpError ? e : new HttpError(500, "That video could not be converted.");
				failed.set(r.id, { uid: r.uid, error });
				setTimeout(() => failed.delete(r.id), HOUR).unref();
			}
			await erase(r);
		} finally {
			progress.delete(r.id);
			cancelled.delete(r.id);
			current = null;
		}
	}
}

/** Picks up conversions that a restart interrupted. */
export const resumeConversions = (): void => void convertWaiting().catch(console.error);

/** Accounts keep their videos, guests only for some hours. */
const keepUntil = (uid: string) => (uid.startsWith("u") ? null : Date.now() + config.guestUploadHours * HOUR);

/** Gives the videos of a guest to an account and keeps them, as far as they fit. The rest still expires. */
export function claimUploads(from: string, to: string): void {
	let used = (q.used.get(to) as { n: number }).n;
	for (const r of q.guest.all(from) as unknown as Row[]) {
		if (used + r.size > config.quota) continue;
		used += r.size;
		q.claim.run(to, r.done === 1 && r.ext !== "vtt" ? null : r.expires, r.id);
	}
}

/** Appends one chunk. The client may ask for the offset and continue after a dropped connection. */
export async function append(
	s: Session,
	id: string,
	at: number,
	body: Readable,
): Promise<UploadState> {
	const r = mine(s, id);
	if (r.done) return state(r);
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
		const convert = await needsConversion(partPath(r), r.ext);
		if (!convert && !(await looksLikeMedia(partPath(r)))) {
			await remove(r);
			throw new HttpError(400, "That file is not a video.");
		}
		await fsp.rename(partPath(r), finalPath(r));
		if (convert) {
			q.convert.run(id);
			resumeConversions();
			return { offset: r.size, converting: 0 };
		}
		await makeThumb(r);
		q.done.run(s.user_id ? null : Date.now() + config.guestUploadHours * HOUR, id);
		return { offset: r.size, upload: toUpload(q.get.get(id) as unknown as Row) };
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

/** The words and times of an .ass or .ssa file. Its fonts, colors and positions are left out. */
function assToVtt(t: string): string {
	const events = t.slice(t.search(/^\[Events\]/im));
	const format = (/^Format:(.*)$/im.exec(events)?.[1] ?? "").split(",").map(s => s.trim().toLowerCase());
	const [from, to, words] = ["start", "end", "text"].map(n => format.indexOf(n));
	const time = (s = "") => (/^\d:\d\d:\d\d\.\d\d$/.test(s.trim()) ? `0${s.trim()}0` : null);
	const cues = [...events.matchAll(/^Dialogue:(.*)$/gim)].flatMap(([, line]) => {
		const f = line.split(",");
		const [a, b] = [time(f[from]), time(f[to])];
		const text = f.slice(words).join(",").replace(/\{[^{}]*\}/g, "").replace(/\\h/g, " ").replace(/\\n/gi, "\n").replace(/\n{2,}/g, "\n").trim();
		return a && b && text ? [`${a} --> ${b}\n${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}`] : [];
	});
	return `WEBVTT\n\n${cues.sort().join("\n\n")}`;
}

export function toVtt(text: string): string {
	let t = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
	if (/^\[Script Info\]/i.test(t)) t = assToVtt(t);
	const body = t.startsWith("WEBVTT") ? t : `WEBVTT\n\n${t.replace(/(\d\d:\d\d:\d\d),(\d{3})/g, "$1.$2")}`;
	if (!/\d\d:\d\d[.,]\d{3} --> /.test(body)) throw new HttpError(400, "That is not a .srt, .vtt, .ass or .ssa subtitle file.");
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

/** The video, its picture and, once converted, the files of every language. */
const filesOf = async (r: Row): Promise<string[]> =>
	(await fsp.readdir(config.mediaDir)).filter(f => f.startsWith(r.id)).map(f => path.join(config.mediaDir, f));

async function erase(r: Row): Promise<void> {
	await Promise.all((await filesOf(r)).map(f => fsp.rm(f, { force: true })));
	q.drop.run(r.id);
}

async function remove(r: Row): Promise<void> {
	if (current?.id === r.id) {
		// The conversion loop deletes the files once ffmpeg has let go of them.
		cancelled.add(r.id);
		current.process?.kill("SIGKILL");
	} else await erase(r);
}

export const destroy = (s: Session, id: string): Promise<void> => remove(mine(s, id));

export async function purgeUploads(): Promise<void> {
	for (const r of q.old.all(Date.now()) as unknown as Row[]) if (!busy.has(r.id) && r.done !== 2) await remove(r);
}
