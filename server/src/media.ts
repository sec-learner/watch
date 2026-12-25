import { DEFAULT_SKIP, type Media, type MediaKind, SKIP_KINDS } from "../../shared/protocol.ts";
import { cleanText } from "./auth.ts";
import { config } from "./config.ts";
import { driveType, driveUrl } from "./drive.ts";
import { HttpError } from "./errors.ts";
import { safeFetch } from "./fetch.ts";

const YT_ID = /^[\w-]{11}$/;
const FILE_EXT = /\.(mp4|m4v|mkv|webm|mov|ogv|mp3|m4a|ogg|opus|flac|wav)$/i;

export type Parsed =
	| { type: "youtube"; id: string }
	| { type: "playlist"; id: string; video?: string }
	| { type: "vimeo"; id: string }
	| { type: "peertube"; host: string; id: string }
	| { type: "drive"; id: string; key?: string }
	| { type: "archive"; id: string; file?: string }
	| { type: "refused"; why: string }
	| { type: "file" | "hls" | "dash"; url: string }
	| { type: "unknown"; url: string };

export function parseLink(input: string): Parsed | null {
	let u: URL;
	try {
		u = new URL(input.trim());
	} catch {
		return null;
	}
	if (u.protocol !== "https:" && u.protocol !== "http:") return null;
	const host = u.hostname.replace(/^(www|m|music)\./, "");
	const parts = u.pathname.split("/").filter(Boolean);

	if (host === "youtube.com" || host === "youtube-nocookie.com" || host === "youtu.be") {
		const id =
			host === "youtu.be"
				? parts[0]
				: (u.searchParams.get("v") ??
					(["shorts", "live", "embed", "v"].includes(parts[0]) ? parts[1] : undefined));
		const list = u.searchParams.get("list");
		const video = id && YT_ID.test(id) ? id : undefined;
		// "RD…" lists are personal mixes that the API cannot read.
		if (list && /^[\w-]{10,64}$/.test(list) && !list.startsWith("RD")) return { type: "playlist", id: list, video };
		return video ? { type: "youtube", id: video } : null;
	}
	if (host === "vimeo.com" || host === "player.vimeo.com") {
		const i = parts.findIndex(p => /^\d+$/.test(p));
		if (i < 0) return null;
		// Unlisted Vimeo videos carry a hash after the id.
		const hash = u.searchParams.get("h") ?? parts[i + 1];
		return { type: "vimeo", id: hash && /^[0-9a-f]{6,}$/.test(hash) ? `${parts[i]}/${hash}` : parts[i] };
	}
	if (host === "drive.google.com" || host === "drive.usercontent.google.com") {
		if (parts.includes("folders")) return { type: "refused", why: "That is a Google Drive folder. Share the video file itself." };
		const id = parts[0] === "file" && parts[1] === "d" ? parts[2] : u.searchParams.get("id");
		if (!id || !/^[\w-]{20,100}$/.test(id)) return null;
		const key = u.searchParams.get("resourcekey");
		return { type: "drive", id, ...(key && /^[\w-]{5,60}$/.test(key) && { key }) };
	}
	if (host === "dropbox.com") {
		if (parts[0] === "sh" || (parts[0] === "scl" && parts[1] === "fo"))
			return { type: "refused", why: "That is a Dropbox folder. Share the video file itself." };
		// The share page becomes the file itself with raw=1.
		u.searchParams.delete("dl");
		u.searchParams.set("raw", "1");
		return FILE_EXT.test(u.pathname) ? { type: "file", url: u.href } : { type: "unknown", url: u.href };
	}
	if (host === "archive.org" && (parts[0] === "details" || parts[0] === "embed") && /^[\w.-]{1,100}$/.test(parts[1] ?? "")) {
		try {
			return { type: "archive", id: parts[1], ...(parts[2] && { file: decodeURIComponent(parts.slice(2).join("/")) }) };
		} catch {
			return null;
		}
	}
	if (host === "mega.nz" || host === "mega.io" || host === "mega.co.nz")
		return {
			type: "refused",
			why: "MEGA encrypts its files, so they cannot be played here. Download the video and use Upload, or share it from Google Drive or Dropbox.",
		};
	if (/\.m3u8$/i.test(u.pathname)) return { type: "hls", url: u.href };
	if (/\.mpd$/i.test(u.pathname)) return { type: "dash", url: u.href };
	if (FILE_EXT.test(u.pathname)) return { type: "file", url: u.href };
	const pt = u.pathname.match(/^\/(?:w|videos\/(?:watch|embed))\/([\w-]{10,40})$/);
	if (pt) return { type: "peertube", host: u.host, id: pt[1] };
	return { type: "unknown", url: u.href };
}

export function isoDuration(s: string): number | undefined {
	const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s ?? "");
	if (!m) return undefined;
	const [d, h, min, sec] = m.slice(1).map(x => Number(x ?? 0));
	return d * 86400 + h * 3600 + min * 60 + sec || undefined;
}

const cache = new Map<string, { until: number; value: Media[] }>();
async function cached(key: string, load: () => Promise<Media[]>): Promise<Media[]> {
	const hit = cache.get(key);
	if (hit && hit.until > Date.now()) return hit.value;
	const value = await load();
	cache.delete(key);
	cache.set(key, { until: Date.now() + 6 * 3_600_000, value });
	if (cache.size > 500) cache.delete(cache.keys().next().value as string);
	return value;
}

async function yt(path: string, params: Record<string, string>): Promise<any> {
	const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	const r = await fetch(url, {
		headers: { "x-goog-api-key": config.youtubeKey },
		signal: AbortSignal.timeout(8000),
	});
	if (r.status === 403) throw new HttpError(503, "YouTube search limit reached for today. Paste a link instead.");
	if (r.status === 404) throw new HttpError(404, "That YouTube playlist was not found.");
	if (!r.ok) throw new HttpError(502, "YouTube did not answer. Try again.");
	return r.json();
}

const ytThumb = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

async function ytVideos(ids: string[]): Promise<Media[]> {
	if (!ids.length) return [];
	const data = await yt("videos", { part: "snippet,contentDetails,status", id: ids.join(",") });
	const found = new Map<string, Media>();
	for (const v of data.items ?? []) {
		if (v.status?.embeddable === false) continue;
		found.set(v.id, {
			kind: "youtube",
			ref: v.id,
			title: cleanText(v.snippet.title, 200),
			thumb: ytThumb(v.id),
			duration: isoDuration(v.contentDetails?.duration),
		});
	}
	return ids.flatMap(id => found.get(id) ?? []);
}

async function oembed(endpoint: string, page: string): Promise<any> {
	const r = await fetch(`${endpoint}?format=json&url=${encodeURIComponent(page)}`, {
		signal: AbortSignal.timeout(8000),
	});
	if (r.ok) return r.json();
	if (r.status === 401 || r.status === 403) throw new HttpError(400, "The owner does not allow this video on other sites.");
	throw new HttpError(404, "That video was not found.");
}

export function search(query: string): Promise<Media[]> {
	if (!config.youtubeKey) throw new HttpError(503, "Search is not set up on this server. Paste a link instead.");
	const q = cleanText(query, 100).toLowerCase();
	if (q.length < 2) return Promise.resolve([]);
	return cached(`s:${q}`, async () => {
		const data = await yt("search", { part: "id", type: "video", videoEmbeddable: "true", maxResults: "15", q });
		return ytVideos((data.items ?? []).map((i: any) => i.id.videoId));
	});
}

function fileTitle(url: string): string {
	const last = new URL(url).pathname.split("/").pop() || url;
	try {
		return cleanText(decodeURIComponent(last), 200);
	} catch {
		return cleanText(last, 200);
	}
}

function requireHttps(url: string): void {
	if (!url.startsWith("https://")) throw new HttpError(400, "Only https:// video links work, because browsers block http.");
}

export async function resolve(input: string): Promise<Media[]> {
	const p = parseLink(input);
	if (!p) throw new HttpError(400, "That does not look like a video link.");
	switch (p.type) {
		case "youtube":
			return cached(`y:${p.id}`, async () => {
				if (config.youtubeKey) {
					const found = await ytVideos([p.id]);
					if (!found.length) throw new HttpError(404, "That video is private, deleted, or cannot be embedded.");
					return found;
				}
				const o = await oembed("https://www.youtube.com/oembed", `https://www.youtube.com/watch?v=${p.id}`);
				return [{ kind: "youtube", ref: p.id, title: cleanText(o.title, 200), thumb: ytThumb(p.id) }];
			});
		case "playlist":
			if (!config.youtubeKey) {
				if (p.video) return resolve(`https://youtu.be/${p.video}`);
				throw new HttpError(503, "Playlists need a YouTube API key on this server.");
			}
			return cached(`p:${p.id}`, async () => {
				const ids: string[] = [];
				let page = "";
				do {
					const d = await yt("playlistItems", {
						part: "contentDetails",
						playlistId: p.id,
						maxResults: "50",
						...(page && { pageToken: page }),
					});
					ids.push(...(d.items ?? []).map((i: any) => i.contentDetails.videoId));
					page = d.nextPageToken ?? "";
				} while (page && ids.length < 100);
				const out: Media[] = [];
				for (let i = 0; i < ids.length; i += 50) out.push(...(await ytVideos(ids.slice(i, i + 50))));
				if (!out.length) throw new HttpError(404, "That playlist has no playable videos.");
				return out;
			});
		case "vimeo":
			return cached(`v:${p.id}`, async () => {
				const o = await oembed("https://vimeo.com/api/oembed.json", `https://vimeo.com/${p.id}`);
				return [
					{
						kind: "vimeo",
						ref: p.id,
						title: cleanText(o.title, 200),
						thumb: httpsUrl(o.thumbnail_url),
						duration: Number(o.duration) || undefined,
					},
				];
			});
		case "peertube":
			return cached(`t:${p.host}/${p.id}`, async () => {
				const base = `https://${p.host}`;
				const r = await outside(`${base}/api/v1/videos/${p.id}`);
				let v: any;
				try {
					v = r.status === 200 ? JSON.parse(r.body) : null;
				} catch {
					v = null;
				}
				const hls = httpsUrl(v?.streamingPlaylists?.[0]?.playlistUrl);
				const file = httpsUrl(v?.files?.[0]?.fileUrl);
				if (!hls && !file) throw new HttpError(404, "No playable video was found at that link.");
				return [
					{
						kind: hls ? "hls" : "file",
						ref: (hls ?? file) as string,
						title: cleanText(v.name, 200),
						thumb: v.previewPath ? httpsUrl(new URL(v.previewPath, base).href) : undefined,
						duration: v.isLive ? undefined : Number(v.duration) || undefined,
					},
				];
			});
		case "refused":
			throw new HttpError(400, p.why);
		case "drive":
			return cached(`d:${p.id}`, async () => {
				const url = driveUrl(p.id, p.key);
				const r = await outside(url, "HEAD");
				if (r.status !== 200 || !r.name)
					throw new HttpError(404, "Google Drive did not give that file. Set its sharing to \"Anyone with the link\".");
				if (!driveType(r.name)) throw new HttpError(400, "That Google Drive file is not a video that browsers can play. MP4 works best.");
				return [{ kind: "file", ref: url, title: cleanText(r.name, 200) }];
			});
		case "archive":
			return cached(`a:${p.id}/${p.file ?? ""}`, async () => {
				const r = await outside(`https://archive.org/metadata/${p.id}`);
				let v: any;
				try {
					v = r.status === 200 ? JSON.parse(r.body) : null;
				} catch {
					v = null;
				}
				const f = archiveFile(v?.files ?? [], p.file);
				if (!f) throw new HttpError(404, "No playable video was found at that link.");
				const path = f.name.split("/").map(encodeURIComponent).join("/");
				return [
					{
						kind: "file",
						ref: `https://archive.org/download/${p.id}/${path}`,
						title: cleanText(p.file ? f.name : [v.metadata?.title].flat()[0], 200) || p.id,
						thumb: `https://archive.org/services/img/${p.id}`,
						duration: Number(f.length) || undefined,
					},
				];
			});
		case "unknown": {
			// No known file ending: ask the server what it is.
			requireHttps(p.url);
			const { type } = await outside(p.url, "HEAD");
			const kind: MediaKind | null = type.includes("mpegurl")
				? "hls"
				: type.includes("dash+xml")
					? "dash"
					: /^(video|audio)\//.test(type)
						? "file"
						: null;
			if (!kind) throw new HttpError(400, "No video was found at that link.");
			return [{ kind, ref: p.url, title: fileTitle(p.url) }];
		}
		default:
			requireHttps(p.url);
			return [{ kind: p.type, ref: p.url, title: fileTitle(p.url) }];
	}
}

/** The best file for browsers in an Internet Archive item: the named one if it plays, else an mp4. */
export function archiveFile(files: any[], wanted?: string): { name: string; length?: string } | undefined {
	const open = files.filter(f => typeof f?.name === "string" && f.private !== "true");
	if (wanted) {
		const exact = open.find(f => f.name === wanted && FILE_EXT.test(f.name));
		if (exact) return exact;
	}
	const mp4 = open.filter(f => /\.mp4$/i.test(f.name) && (!wanted || f.original === wanted));
	return mp4.find(f => /h\.?264/i.test(f.format ?? "")) ?? mp4[0] ?? (wanted ? undefined : open.find(f => /\.webm$/i.test(f.name)));
}

async function outside(url: string, method?: "HEAD") {
	try {
		return await safeFetch(url, method);
	} catch (e) {
		if (e instanceof HttpError) throw e;
		throw new HttpError(502, "That site could not be reached.");
	}
}

function httpsUrl(v: unknown): string | undefined {
	if (typeof v !== "string" || v.length > 2000) return undefined;
	try {
		const u = new URL(v);
		return u.protocol === "https:" ? u.href : undefined;
	} catch {
		return undefined;
	}
}

/** Links to our own uploads. They may be plain http during local development. */
export function isOwnMedia(url: string): boolean {
	const base = config.mediaBase || config.publicUrl;
	return url.startsWith(`${base}/media/`) && !url.includes("..");
}

/** Checks one queue entry sent by a client. Returns null when it is not acceptable. */
export function cleanMedia(m: any): Media | null {
	if (!m || typeof m !== "object" || typeof m.ref !== "string") return null;
	let ref: string | undefined;
	if (m.kind === "youtube") ref = YT_ID.test(m.ref) ? m.ref : undefined;
	else if (m.kind === "vimeo") ref = /^\d{1,12}(\/[0-9a-f]{6,20})?$/.test(m.ref) ? m.ref : undefined;
	else if (["file", "hls", "dash"].includes(m.kind)) ref = isOwnMedia(m.ref) ? m.ref : httpsUrl(m.ref);
	if (!ref) return null;
	const d = Number(m.duration);
	const at = Math.floor(Number(m.start));
	return {
		// Converted uploads are streams, whatever the app calls them.
		kind: isOwnMedia(ref) && ref.endsWith(".m3u8") ? "hls" : m.kind,
		ref,
		title: cleanText(m.title, 200) || "Untitled",
		thumb: httpsUrl(m.thumb),
		duration: d > 0 && d < 1_000_000 ? d : undefined,
		start: at > 0 && at < 1_000_000 ? at : undefined,
	};
}

export type Segment = [start: number, end: number];

/** The time in links such as youtu.be/…?t=1m30s, in seconds. */
export function startTime(link: string): number | undefined {
	const t = /[?&#](?:t|start)=([\dhms]+)/.exec(link)?.[1] ?? "";
	const [, h, m, s] = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t) ?? [];
	return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0) || undefined;
}

/** Segments to skip, from the SponsorBlock community database (CC BY-NC-SA 4.0). */
export async function segments(id: string, wanted?: string): Promise<Segment[]> {
	const kinds = wanted === undefined ? DEFAULT_SKIP : SKIP_KINDS.filter(k => wanted.split(",").includes(k));
	if (!YT_ID.test(id) || !kinds.length) return [];
	const r = await fetch(
		`https://sponsor.ajay.app/api/skipSegments?videoID=${id}&categories=${encodeURIComponent(JSON.stringify(kinds))}`,
		{ signal: AbortSignal.timeout(5000) },
	);
	if (!r.ok) return [];
	return ((await r.json()) as any[]).filter(s => s.actionType === "skip").map(s => s.segment as Segment);
}
