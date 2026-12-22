import crypto from "node:crypto";
import https from "node:https";
import type { FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "./errors.ts";
import { fileName } from "./fetch.ts";

const HOST = "https://drive.usercontent.google.com";
const TYPES: Record<string, string> = {
	mp4: "video/mp4", m4v: "video/mp4", mov: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", ogv: "video/ogg",
	mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", wav: "audio/wav",
};

export function driveUrl(id: string, key?: string): string {
	const u = new URL("/download", HOST);
	u.search = new URLSearchParams({ id, export: "download", confirm: "t", ...(key && { resourcekey: key }) }).toString();
	return u.href;
}

export const driveType = (name = "") => TYPES[name.split(".").pop()?.toLowerCase() ?? ""];

const MAX_STREAMS = 30;
const MAX_PER_USER = 4;
const open = new Map<string, number>();
let total = 0;

const secret = crypto.randomBytes(32);
const sign = (...parts: string[]) => crypto.createHmac("sha256", secret).update(parts.join("\n")).digest("base64url");

/** A link for a video tag, which cannot send the session. It works for this file only and for 12 hours. */
export function driveTicket(uid: string, id: unknown, key: unknown): string {
	if (typeof id !== "string" || !/^[\w-]{20,100}$/.test(id)) throw new HttpError(400, "Bad file id.");
	const k = key === undefined ? "" : key;
	if (typeof k !== "string" || !/^[\w-]{0,60}$/.test(k)) throw new HttpError(400, "Bad file id.");
	const until = String(Date.now() + 12 * 3_600_000);
	return `/api/drive?${new URLSearchParams({ id, key: k, uid, until, sig: sign(id, k, uid, until) })}`;
}

/**
 * Passes a public Google Drive video on to a browser. Drive answers apps, but refuses
 * players on other websites. Nothing is stored here.
 */
export function driveStream(req: FastifyRequest, reply: FastifyReply): Promise<void> {
	const q = req.query as Record<string, unknown>;
	const [id, key, uid, until, sig] = [q.id, q.key, q.uid, q.until, q.sig].map(v => (typeof v === "string" ? v : ""));
	const right = Buffer.from(sign(id, key, uid, until));
	const given = Buffer.from(sig);
	if (given.length !== right.length || !crypto.timingSafeEqual(given, right) || Number(until) < Date.now())
		throw new HttpError(403, "This link has expired. Reload the page.");
	const mine = open.get(uid) ?? 0;
	if (total >= MAX_STREAMS || mine >= MAX_PER_USER) throw new HttpError(429, "Too many videos are being loaded. Try again shortly.");
	open.set(uid, mine + 1);
	total++;
	let freed = false;
	const free = () => {
		if (freed) return;
		freed = true;
		total--;
		const n = (open.get(uid) ?? 1) - 1;
		if (n > 0) open.set(uid, n);
		else open.delete(uid);
	};
	return new Promise((resolve, reject) => {
		const range = /^bytes=\d*-\d*$/.test(req.headers.range ?? "") ? req.headers.range : undefined;
		const up = https.get(driveUrl(id, key), { headers: { ...(range && { range }) }, timeout: 20_000 }, r => {
			const type = driveType(fileName(String(r.headers["content-disposition"] ?? "")));
			const ok = r.statusCode === 200 || r.statusCode === 206;
			if ((!ok || !type) && r.statusCode !== 416) {
				up.destroy();
				free();
				reject(new HttpError(404, "Google Drive did not give a playable video."));
				return;
			}
			reply.hijack();
			const head: Record<string, string> = {
				"accept-ranges": "bytes",
				"cache-control": "private, max-age=3600",
				"content-type": type ?? "application/octet-stream",
				"x-content-type-options": "nosniff",
				"x-accel-buffering": "no",
			};
			for (const h of ["content-length", "content-range"]) if (r.headers[h]) head[h] = String(r.headers[h]);
			reply.raw.writeHead(r.statusCode as number, head);
			reply.raw.on("error", () => up.destroy());
			r.on("error", () => reply.raw.destroy());
			r.pipe(reply.raw);
			resolve();
		});
		// Covers both a finished video and a viewer who left.
		reply.raw.on("close", () => {
			free();
			up.destroy();
		});
		up.on("timeout", () => {
			// A paused viewer reads nothing for a while. Only give up when Drive never answered.
			if (!reply.raw.headersSent) up.destroy(new Error("timeout"));
		});
		up.on("error", () => {
			free();
			if (reply.raw.headersSent) reply.raw.destroy();
			else reject(new HttpError(502, "Google Drive could not be reached."));
		});
	});
}
