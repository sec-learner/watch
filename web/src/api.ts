import { signal } from "@preact/signals";
import type { Me, Media, RoomSummary, ServerInfo, Upload, UploadState } from "../../shared/protocol.ts";

const KEY = "watch.token";

export const me = signal<Me | null>(null);
export const info = signal<ServerInfo | null>(null);
export const token = () => localStorage.getItem(KEY) ?? "";

export class ApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

async function raw(method: string, url: string, body?: BodyInit, type?: string, signal?: AbortSignal): Promise<any> {
	let r: Response;
	try {
		r = await fetch(url, {
			method,
			body,
			signal,
			headers: { authorization: `Bearer ${token()}`, ...(type && { "content-type": type }) },
		});
	} catch {
		throw new ApiError(0, "Could not reach the server. Check your connection.");
	}
	const data = await r.json().catch(() => null);
	if (!r.ok) throw new ApiError(r.status, data?.error ?? "Something went wrong.");
	return data;
}

const json = (method: string, url: string, body?: unknown) =>
	raw(method, url, body === undefined ? undefined : JSON.stringify(body), body === undefined ? undefined : "application/json");

/** Makes sure we have a working identity. Visitors get a guest one automatically. */
export async function ensureSession(): Promise<void> {
	if (token()) {
		try {
			me.value = await json("GET", "/api/me");
			return;
		} catch (e) {
			if (!(e instanceof ApiError) || e.status !== 401) throw e;
		}
	}
	await signInWith(json("POST", "/api/session", {}));
}

async function signInWith(p: Promise<{ token: string }>): Promise<void> {
	localStorage.setItem(KEY, (await p).token);
	me.value = await json("GET", "/api/me");
}

export const api = {
	info: async () => (info.value = await json("GET", "/api/info")),
	login: (login: string, password: string) => signInWith(json("POST", "/api/auth/login", { login, password })),
	register: (name: string, email: string, password: string) =>
		signInWith(json("POST", "/api/auth/register", { name, email, password })),
	password: (current: string, password: string) => signInWith(json("POST", "/api/auth/password", { current, password })),
	reset: (tok: string, password: string) => signInWith(json("POST", "/api/auth/reset", { token: tok, password })),
	email: async (current: string, email: string) => (me.value = await json("POST", "/api/auth/email", { current, email })),
	forgot: (email: string) => json("POST", "/api/auth/forgot", { email }),
	logout: async () => {
		await json("POST", "/api/auth/logout").catch(() => {});
		localStorage.removeItem(KEY);
		await ensureSession();
	},
	rename: async (name: string) => (me.value = await json("PATCH", "/api/me", { name })),
	rooms: (): Promise<RoomSummary[]> => json("GET", "/api/rooms"),
	myRooms: (): Promise<RoomSummary[]> => json("GET", "/api/rooms/mine"),
	savedRooms: (): Promise<RoomSummary[]> => json("GET", "/api/rooms/saved"),
	saveRoom: (id: string) => json("PUT", `/api/rooms/${id}/saved`),
	unsaveRoom: (id: string) => json("DELETE", `/api/rooms/${id}/saved`),
	createRoom: (r: object): Promise<{ id: string }> => json("POST", "/api/rooms", r),
	deleteRoom: (id: string) => json("DELETE", `/api/rooms/${id}`),
	resolve: (url: string): Promise<Media[]> => json("GET", `/api/resolve?url=${encodeURIComponent(url)}`),
	search: (q: string): Promise<Media[]> => json("GET", `/api/search?q=${encodeURIComponent(q)}`),
	drive: (id: string | null, key?: string): Promise<{ url: string }> => json("POST", "/api/drive", { id, key }),
	segments: (id: string, kinds: readonly string[]): Promise<[number, number][]> => json("GET", `/api/segments/${id}?kinds=${kinds}`),
	ice: (): Promise<RTCConfiguration> => json("GET", "/api/ice"),
	uploads: (): Promise<Upload[]> => json("GET", "/api/uploads"),
	deleteUpload: (id: string) => json("DELETE", `/api/uploads/${id}`),
	subtitles: (text: string): Promise<{ url: string }> => raw("POST", "/api/uploads/subtitles", text, "text/plain"),
};

export interface UploadControl {
	progress: (done: number, converting: boolean) => void;
	stop: AbortSignal;
	/** Aborted while the upload is paused. */
	paused: () => AbortSignal;
	resumed: () => Promise<void>;
}

/** Sends a file in chunks. After a dropped connection or a pause it asks how much arrived and continues. */
export async function uploadFile(file: File, { progress, stop, paused, resumed }: UploadControl): Promise<Upload> {
	const cfg = info.value ?? (await api.info());
	const base = cfg.uploadBase;
	const { id } = await json("POST", `${base}/api/uploads`, { name: file.name, size: file.size });
	let at = 0;
	let failures = 0;
	for (;;) {
		if (stop.aborted) {
			json("DELETE", `${base}/api/uploads/${id}`).catch(() => {});
			throw new ApiError(0, "Upload cancelled.");
		}
		if (at < file.size && paused().aborted) {
			await resumed();
			continue;
		}
		try {
			const url = `${base}/api/uploads/${id}`;
			// Everything has arrived: the server may still be turning it into an MP4.
			const r: UploadState =
				at >= file.size
					? await json("GET", url)
					: await raw("PUT", `${url}?offset=${at}`, file.slice(at, at + cfg.chunk), "application/octet-stream", AbortSignal.any([stop, paused()]));
			at = r.offset;
			failures = 0;
			if (r.upload) return r.upload;
			progress(r.converting ?? at / file.size, r.converting !== undefined);
			if (r.converting !== undefined) await new Promise(f => setTimeout(f, 1500));
		} catch (e) {
			const s = (e as ApiError).status;
			// Not a failure: we hung up ourselves. Part of the chunk may have arrived.
			if (paused().aborted) await resumed();
			else if (stop.aborted) continue;
			else if ((s && s !== 409 && s < 500) || ++failures > 8) throw e;
			else await new Promise(f => setTimeout(f, Math.min(1000 * 2 ** failures, 15_000)));
			at = await json("GET", `${base}/api/uploads/${id}`).then(r => r.offset, () => at);
		}
	}
}
