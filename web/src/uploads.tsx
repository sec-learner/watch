import { signal } from "@preact/signals";
import type { Upload } from "../../shared/protocol.ts";
import { api, me, uploadFile } from "./api.ts";
import { can, room, send } from "./store.ts";
import { go, Icon, IconButton, Link, oops, toast } from "./ui.tsx";

/** The one upload that may be running. It belongs to the page and not to a room, so it goes on while people look around. */
interface Job {
	name: string;
	size: number;
	/** 0 to 1. */
	done: number;
	converting: boolean;
	paused: boolean;
	/** The room it was started in. */
	room: string | null;
	result?: Upload;
	added?: boolean;
	error?: string;
}
export const job = signal<Job | null>(null);
const small = signal(false);
let control: { stop: AbortController; pause: AbortController; go?: () => void } | null = null;

const TYPES = "video/*,audio/*,.mkv,.avi,.divx,.wmv,.asf,.flv,.3gp,.mpg,.mpeg,.vob,.ts,.mts,.m2ts,.ogv";
export const running = () => !!job.value && !job.value.result && !job.value.error;

export function pickFile(accept: string, then: (f: File) => void): void {
	const i = document.createElement("input");
	i.type = "file";
	i.accept = accept;
	i.onchange = () => i.files?.[0] && then(i.files[0]);
	i.click();
}

export function pickUpload(): void {
	if (running()) return toast("One upload at a time. Wait for this one, or cancel it.");
	pickFile(TYPES, start);
}

addEventListener("beforeunload", e => running() && e.preventDefault());

async function start(file: File): Promise<void> {
	const mine = { stop: new AbortController(), pause: new AbortController(), go: undefined as (() => void) | undefined };
	control = mine;
	small.value = false;
	job.value = { name: file.name, size: file.size, done: 0, converting: false, paused: false, room: room.value?.id ?? null };
	const set = (p: Partial<Job>) => control === mine && job.value && (job.value = { ...job.value, ...p });
	try {
		const result = await uploadFile(file, {
			progress: (done, converting) => set({ done, converting }),
			stop: mine.stop.signal,
			paused: () => mine.pause.signal,
			resumed: () => new Promise<void>(f => (mine.go = f)),
		});
		const here = !!room.value && room.value.id === job.value?.room && can("add");
		if (here) add(result);
		set({ result, added: here });
	} catch (e) {
		if (!mine.stop.signal.aborted) set({ error: e instanceof Error ? e.message : String(e) });
		else if (control === mine) job.value = null;
	}
}

const media = (u: Upload) => ({ kind: "file" as const, ref: u.url, title: u.name, thumb: u.thumb });
const add = (u: Upload) => send({ t: "add", items: [media(u)] });

function pause(on: boolean): void {
	const c = control;
	if (!c || !job.value) return;
	if (on) c.pause.abort();
	else {
		c.pause = new AbortController();
		c.go?.();
	}
	job.value = { ...job.value, paused: on };
}

function cancel(): void {
	control?.stop.abort();
	// A paused upload has to wake up to notice.
	control?.go?.();
}

export const copy = (url: string) => navigator.clipboard.writeText(url).then(() => toast("Link copied."), () => void prompt("Link", url));

/** Opens a new room that starts with this video. The queue entry waits until we are in. */
export async function watch(u: Upload): Promise<void> {
	const r = await api.createRoom({ title: u.name.replace(/\.\w{2,4}$/, "").slice(0, 60) });
	go(`/r/${r.id}`);
	const off = room.subscribe(x => {
		if (x?.id !== r.id) return;
		queueMicrotask(() => {
			off();
			add(u);
		});
	});
	// Whoever never gets in must not add it to some later room.
	setTimeout(off, 20_000);
}

/** Floats in the corner on every page. */
export function UploadBox() {
	const j = job.value;
	if (!j) return null;
	const percent = `${Math.floor(j.done * 100)}%`;
	const word = j.error ? "Upload failed" : j.result ? "Uploaded" : j.converting ? "Converting" : j.paused ? "Paused" : "Uploading";
	if (small.value)
		return (
			<button class="upbox row mini-up" aria-label={`${word} ${running() ? percent : ""}. Show the upload`} onClick={() => (small.value = false)}>
				<Icon name="upload" /> {running() ? percent : word}
			</button>
		);
	const u = j.result;
	const r = room.value;
	return (
		<section class="upbox stack" aria-label="Upload">
			<div class="row">
				<b class="grow clip" title={j.name}>
					{j.name}
				</b>
				<IconButton icon="down" label="Make smaller" onClick={() => (small.value = true)} />
				{!running() && <IconButton icon="close" label="Close" onClick={() => (job.value = null)} />}
			</div>
			{running() && (
				<>
					<progress value={j.done} aria-label="Upload progress" />
					<div class="row">
						<small class="grow">
							{word} {percent}
							{!j.converting && ` · ${mb(j.done * j.size)} of ${mb(j.size)}`}
						</small>
						{!j.converting && <button onClick={() => pause(!j.paused)}>{j.paused ? "Resume" : "Pause"}</button>}
						<button onClick={cancel}>Cancel</button>
					</div>
				</>
			)}
			{j.error && <p class="bad">{j.error}</p>}
			{u && (
				<>
					<small role="status">
						{j.added ? "It is in the queue." : "It is ready."}{" "}
						{!me.value?.account && u.expires && (
							<>
								Kept for {Math.max(1, Math.round((u.expires - Date.now()) / 3_600_000))} hours. <Link to="/account">Sign in</Link> to keep it.
							</>
						)}
					</small>
					<div class="row wrap">
						<button onClick={() => copy(u.url)}>Copy link</button>
						{r && !j.added && can("add") && (
							<button
								class="primary"
								onClick={() => {
									add(u);
									job.value = { ...j, added: true };
								}}
							>
								Add to this room
							</button>
						)}
						{!r && (
							<button class="primary" onClick={() => watch(u).catch(oops)}>
								Watch in a new room
							</button>
						)}
					</div>
				</>
			)}
		</section>
	);
}
const mb = (n: number) => (n > 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.ceil(n / 1024 ** 2)} MB`);
