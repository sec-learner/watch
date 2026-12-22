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
const COPY_AUDIO = ["aac"];
const PLAYS_AUDIO = [...COPY_AUDIO, "mp3", "opus", "flac"];
const MAX_MS = 6 * 3_600_000;

interface Stream {
	index: number;
	codec_type: string;
	codec_name?: string;
	pix_fmt?: string;
	disposition?: { default?: number; attached_pic?: number };
}

/** False on a computer without ffmpeg. Only MKV, which some browsers play, is then accepted besides the usual files. */
export const canConvert: Promise<boolean> = Promise.all([run("ffmpeg", ["-version"]), run("ffprobe", ["-version"])]).then(
	() => true,
	() => false,
);

const tenBit = (v: Stream) => /p1[02]/.test(v.pix_fmt ?? "");
const canCopy = (v: Stream) => COPY_VIDEO.includes(v.codec_name ?? "") && !(v.codec_name === "h264" && tenBit(v));

function pick(streams: Stream[]): { video?: Stream; sound?: Stream } {
	const sounds = streams.filter(s => s.codec_type === "audio");
	return {
		video: streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic),
		sound: sounds.find(s => s.disposition?.default) ?? sounds[0],
	};
}

/** Which streams to take and how. */
export function plan(streams: Stream[]): string[] {
	const { video, sound } = pick(streams);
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
		...(sound
			? ["-map", `0:${sound.index}`, ...(COPY_AUDIO.includes(sound.codec_name ?? "") ? ["-c:a", "copy", "-bsf:a", "aac_adtstoasc"] : ["-c:a", "aac", "-ac", "2", "-b:a", "160k"])]
			: []),
	];
}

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
		const { video, sound } = pick((await probe(file, ext)).streams ?? []);
		return !!video && (!canCopy(video) || (!!sound && !PLAYS_AUDIO.includes(sound.codec_name ?? "")));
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

/** Writes `<to>.m3u8` and `<to>.m4s`. */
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

	await new Promise<void>((resolve, reject) => {
		const p = spawn(
			"nice",
			["-n", "15", "ffmpeg", "-nostdin", "-v", "error", "-y", "-progress", "pipe:1", "-fflags", "+genpts", ...input(ext), "-i", from, ...streams,
				"-map_metadata", "-1", "-map_chapters", "-1", "-f", "hls", "-hls_time", "6", "-hls_list_size", "0",
				"-hls_playlist_type", "event", "-hls_segment_type", "fmp4", "-hls_flags", "single_file", "-hls_segment_filename", `${to}.m4s`, `${to}.m3u8`],
			{ stdio: ["ignore", "pipe", "pipe"], timeout: MAX_MS, killSignal: "SIGKILL" },
		);
		started(p);
		let errors = "";
		p.stderr.on("data", d => (errors = (errors + d).slice(-500)));
		// ffmpeg reports twice a second.
		p.stdout.on("data", async () => {
			const ready = await listed(`${to}.m3u8`);
			progress({ ready, length, speed: ready / ((Date.now() - begin) / 1000) });
		});
		p.on("error", reject);
		p.on("close", code => {
			if (code === 0) return resolve();
			console.error("conversion failed:", code, errors);
			reject(new HttpError(422, "That video could not be converted. Convert it to MP4 and upload that."));
		});
	});
}
