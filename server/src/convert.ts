import { type ChildProcess, execFile, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { HttpError } from "./errors.ts";

// MKV, AVI, TS and so on are boxes around a video. Browsers refuse most boxes, so everything
// becomes an HLS stream: one growing MP4 file with a playlist that lists the finished parts.
// It can be watched while the rest is still being converted. Modern video is copied as it is, which is quick and keeps its quality.
// Only old kinds of video (Xvid, WMV, MPEG-2) are encoded again, which takes long on a small server.

const run = promisify(execFile);
/** File endings that always need a new box, with the reader ffmpeg must use for them. */
const READERS: Record<string, string> = {
	mkv: "matroska", avi: "avi", divx: "avi", wmv: "asf", asf: "asf", flv: "flv", "3gp": "mov", "3g2": "mov",
	mpg: "mpeg", mpeg: "mpeg", vob: "mpeg", ts: "mpegts", mts: "mpegts", m2ts: "mpegts", ogv: "ogg",
};
/** These usually play already, but their sound or picture may still be a kind browsers refuse. */
const MAYBE: Record<string, string> = { mp4: "mov", m4v: "mov", mov: "mov" };
export const CONVERTED = Object.keys(READERS);

// The file comes from a visitor: read it as what it claims to be, and never let it open other addresses.
const input = (ext: string) => ["-protocol_whitelist", "file", "-f", READERS[ext] ?? MAYBE[ext]];
const COPY_VIDEO = ["h264", "hevc", "av1", "vp9"];
const MAX_MS = 6 * 3_600_000;
const MAX_SOUNDS = 6;

interface Stream {
	index: number;
	codec_type: string;
	codec_name?: string;
	pix_fmt?: string;
	profile?: string;
	channels?: number;
	width?: number;
	height?: number;
	disposition?: { default?: number; attached_pic?: number };
	tags?: { language?: string; title?: string };
}

/** False on a computer without ffmpeg. Only MKV, which some browsers play, is then accepted besides the usual files. */
export const canConvert: Promise<boolean> = Promise.all([run("ffmpeg", ["-version"]), run("ffprobe", ["-version"])]).then(
	() => true,
	() => false,
);

const tenBit = (v: Stream) => /p1[02]/.test(v.pix_fmt ?? "");
const canCopy = (v: Stream) => COPY_VIDEO.includes(v.codec_name ?? "") && !(v.codec_name === "h264" && tenBit(v));

/** Stereo AAC of the usual kinds is the one sound every phone and browser plays. Surround sound stays silent on some. */
const canCopySound = (s: Stream) => s.codec_name === "aac" && (s.channels ?? 2) <= 2 && ["LC", "HE-AAC", "HE-AACv2"].includes(s.profile ?? "LC");

/** The main sound comes first. */
function pick(streams: Stream[]): { video?: Stream; sounds: Stream[] } {
	const sounds = streams.filter(s => s.codec_type === "audio");
	const main = sounds.find(s => s.disposition?.default) ?? sounds[0];
	return {
		video: streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic),
		sounds: [...sounds].sort((a, b) => Number(b === main) - Number(a === main)).slice(0, MAX_SOUNDS),
	};
}

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
const code = (s: Stream) => /^[a-z]{2,3}$/.exec(s.tags?.language?.toLowerCase() ?? "")?.[0].replace(/^(und|mul|zxx|mis)$/, "") || undefined;

/** What people see when they choose a language, such as "Hindi". No two are the same. */
export function soundNames(sounds: Stream[]): string[] {
	const names: string[] = [];
	for (const [i, s] of sounds.entries()) {
		const c = code(s);
		// The title goes into a playlist, where a quote or line break would end the name.
		const title = (s.tags?.title ?? "").replace(/[\u0000-\u001f"]/g, " ").trim().slice(0, 40);
		const name = (c && LANGUAGES.of(c)) || title || `Audio ${i + 1}`;
		let unique = name;
		for (let n = 2; names.includes(unique); n++) unique = `${name} ${n}`;
		names.push(unique);
	}
	return names;
}

/** Which streams to take and how. */
export function plan(streams: Stream[]): string[] {
	const { video, sounds } = pick(streams);
	if (!video) throw new HttpError(422, "That file has no video in it.");
	return [
		"-map", `0:${video.index}`,
		...(canCopy(video)
			? ["-c:v", "copy"]
			: ["-c:v", "libx264", "-preset", "superfast", "-crf", "23", "-pix_fmt", "yuv420p", "-threads:v", "1",
				"-force_key_frames", "expr:gte(t,n_forced*6)",
				"-vf", "yadif=deint=interlaced,scale=trunc(min(1280\\,iw)/2)*2:-2"]),
		// Apple players only accept HEVC under this name.
		...(video.codec_name === "hevc" ? ["-tag:v", "hvc1"] : []),
		...sounds.flatMap((s, i) => [
			"-map", `0:${s.index}`,
			...(canCopySound(s)
				? [`-c:a:${i}`, "copy", `-bsf:a:${i}`, "aac_adtstoasc"]
				: [`-c:a:${i}`, "aac", `-ac:a:${i}`, "2", `-b:a:${i}`, "160k"]),
		]),
	];
}

/** Several languages: each gets its own file, and everyone downloads only the one they listen to. */
const languages = (sounds: Stream[]): string[] => [
	"-var_stream_map",
	["v:0", ...sounds.map((_, i) => `a:${i}`)].join(" "),
];

async function probe(file: string, ext: string): Promise<{ streams?: Stream[]; format?: { duration?: string } }> {
	const { stdout } = await run("ffprobe", ["-v", "error", ...input(ext), "-show_streams", "-show_format", "-of", "json", file], {
		timeout: 60_000,
		maxBuffer: 4 * 1024 ** 2,
	});
	return JSON.parse(stdout);
}

export async function needsConversion(file: string, ext: string): Promise<boolean> {
	if (!(await canConvert)) return false;
	if (READERS[ext]) return true;
	if (!MAYBE[ext]) return false;
	try {
		const { video, sounds } = pick((await probe(file, ext)).streams ?? []);
		// Browsers cannot switch between the languages inside an MP4, only between those of a stream.
		return !!video && (!canCopy(video) || sounds.length > 1 || sounds.some(s => !canCopySound(s) && s.codec_name !== "mp3"));
	} catch {
		return false;
	}
}

/** How far a running conversion is. All in seconds of video. */
export interface Progress {
	/** Can be watched up to here. */
	ready: number;
	/** 0 when the file does not say. */
	length: number;
	/** Seconds of video finished per second of work. */
	speed: number;
}

/** Seconds that must be ready beyond `pos`, so that watching does not soon catch up with the conversion. */
export const headStart = (p: Progress, pos: number): number =>
	Math.max(30, (p.length ? p.length - pos : 0) * (1.1 - p.speed));

export const enough = (p: Progress, pos: number): boolean => p.ready - pos >= headStart(p, pos);

/** Seconds of video a playlist lists so far. */
const listed = async (playlist: string): Promise<number> => {
	const text = await fsp.readFile(playlist, "utf8").catch(() => "");
	return [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((n, m) => n + Number(m[1]), 0);
};

/** The exact kind of H.264, such as avc1.64001f, from the start of a converted file. Other videos have none. */
async function h264Kind(file: string): Promise<string | null> {
	const f = await fsp.open(file).catch(() => null);
	if (!f) return null;
	try {
		const { buffer, bytesRead } = await f.read(Buffer.alloc(8192), 0, 8192, 0);
		const at = buffer.subarray(0, bytesRead).indexOf("avcC");
		return at < 0 ? null : `avc1.${buffer.subarray(at + 5, at + 8).toString("hex")}`;
	} finally {
		await f.close();
	}
}

/** Writes a picture from the video to `<to>.jpg`. False when there is none to take. */
export async function thumbnail(from: string, ext: string, to: string): Promise<boolean> {
	// Converted videos are MP4 inside.
	const reader = ext === "webm" ? "matroska" : ext === "m4s" ? "mov" : (READERS[ext] ?? MAYBE[ext]);
	if (!reader || !(await canConvert)) return false;
	const open = ["-protocol_whitelist", "file", "-f", reader];
	try {
		const { stdout } = await run("ffprobe", ["-v", "error", ...open, "-show_entries", "format=duration", "-of", "csv=p=0", from], { timeout: 60_000 });
		// Not from the very start, which is often black.
		const at = (Number(stdout) || 0) * 0.1;
		await run(
			"nice",
			["-n", "15", "ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", String(at), "-threads", "1", ...open, "-i", from,
				"-map", "0:V:0", "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", "-f", "mjpeg", `${to}.jpg`],
			{ timeout: 30_000, killSignal: "SIGKILL" },
		);
		if ((await fsp.stat(`${to}.jpg`)).size > 0) return true;
	} catch {
		// Damaged, or only sound.
	}
	await fsp.rm(`${to}.jpg`, { force: true });
	return false;
}

/**
 * Writes `<to>.m3u8` and `<to>.m4s`. With several languages `<to>.m3u8` lists them,
 * and the video and each language are in `<to>_0`, `<to>_1` and so on.
 */
export async function toStream(from: string, ext: string, to: string, progress: (p: Progress) => void, started: (p: ChildProcess) => void): Promise<void> {
	const { size } = await fsp.stat(from);
	const disk = await fsp.statfs(path.dirname(to));
	if (disk.bavail * disk.bsize < size * 1.1 + 200 * 1024 ** 2) throw new HttpError(507, "The server is out of video storage.");

	const info = await probe(from, ext).catch(() => {
		throw new HttpError(422, "That video file is damaged and cannot be read.");
	});
	const streams = plan(info.streams ?? []);
	const length = Number(info.format?.duration) || 0;
	const begin = Date.now();
	const { sounds } = pick(info.streams ?? []);
	const many = sounds.length > 1;
	const out = many ? `${to}_%v` : to;
	const parts = many ? [0, ...sounds.map((_, i) => i + 1)].map(i => `${to}_${i}.m3u8`) : [`${to}.m3u8`];
	const ready = async () => {
		const each = await Promise.all(parts.map(listed));
		// The languages are at most a part or two behind the video, unless one is shorter than it.
		return Math.max(Math.min(...each), each[0] - 15);
	};

	// The list of languages. ffmpeg only completes its own at the very end, which is too late for watching meanwhile.
	let named = !many;
	const name = async () => {
		if (named) return;
		named = true;
		const id = path.basename(to);
		const { width = 0, height = 0 } = pick(info.streams ?? []).video ?? {};
		const kind = await h264Kind(`${to}_0.m4s`);
		const names = soundNames(sounds);
		await fsp.writeFile(`${to}.m3u8`, [
			"#EXTM3U",
			"#EXT-X-VERSION:7",
			...sounds.map((s, i) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="${names[i]}",DEFAULT=${i ? "NO" : "YES"},AUTOSELECT=YES${code(s) ? `,LANGUAGE="${code(s)}"` : ""},URI="${id}_${i + 1}.m3u8"`),
			`#EXT-X-STREAM-INF:BANDWIDTH=${length ? Math.ceil(size * 8 / length) : 5_000_000}`
				+ (width && height ? `,RESOLUTION=${width}x${height}` : "") + (kind ? `,CODECS="${kind},mp4a.40.2"` : "") + `,AUDIO="a"`,
			`${id}_0.m3u8`,
			"",
		].join("\n"));
	};

	await new Promise<void>((resolve, reject) => {
		const p = spawn(
			"nice",
			["-n", "15", "ffmpeg", "-nostdin", "-v", "error", "-y", "-progress", "pipe:1", "-fflags", "+genpts", ...input(ext), "-i", from, ...streams,
				"-map_metadata", "-1", "-map_chapters", "-1", "-f", "hls", "-hls_time", "6", "-hls_list_size", "0",
				"-hls_playlist_type", "event", "-hls_segment_type", "fmp4", "-hls_flags", "single_file",
				...(many ? languages(sounds) : []),
				"-hls_segment_filename", `${out}.m4s`, `${out}.m3u8`],
			{ stdio: ["ignore", "pipe", "pipe"], timeout: MAX_MS, killSignal: "SIGKILL" },
		);
		started(p);
		let errors = "";
		p.stderr.on("data", d => (errors = (errors + d).slice(-500)));
		// ffmpeg reports twice a second.
		p.stdout.on("data", async () => {
			const done = await ready();
			if (done) await name();
			progress({ ready: done, length, speed: done / ((Date.now() - begin) / 1000) });
		});
		p.on("error", reject);
		p.on("close", code => {
			if (code === 0) return resolve(name());
			console.error("conversion failed:", code, errors);
			reject(new HttpError(422, "That video could not be converted. Convert it to MP4 and upload that."));
		});
	});
}
