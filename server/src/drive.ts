import https from "node:https";
import type { FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "./errors.ts";
import { fileName } from "./fetch.ts";

const HOST = "https://drive.usercontent.google.com";
const TYPES: Record<string, string> = {
	mp4: "video/mp4", m4v: "video/mp4", mov: "video/mp4", webm: "video/webm", ogv: "video/ogg",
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

/**
 * Passes a public Google Drive video on to a browser. Drive answers apps, but refuses
 * players on other websites. Nothing is stored here.
 */
export function driveStream(uid: string, req: FastifyRequest, reply: FastifyReply): Promise<void> {
	const { id, key } = req.query as Record<string, unknown>;
	if (typeof id !== "string" || !/^[\w-]{20,100}$/.test(id)) throw new HttpError(400, "Bad file id.");
	if (key !== undefined && (typeof key !== "string" || !/^[\w-]{5,60}$/.test(key))) throw new HttpError(400, "Bad file id.");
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
		const up = https.get(driveUrl(id, key as string | undefined), { headers: { ...(range && { range }) }, timeout: 20_000 }, r => {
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
