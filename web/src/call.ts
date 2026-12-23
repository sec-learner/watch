import { effect, signal, untracked } from "@preact/signals";
import type { CallState } from "../../shared/protocol.ts";
import { api } from "./api.ts";
import { callHook, members, self, send, sendCallState } from "./store.ts";
import { oops, toast } from "./ui.tsx";

export const active = signal<"no" | "joining" | "yes">("no");
export const mine = signal<CallState>({ mic: false, cam: false, screen: false });
export const localVideo = signal<MediaStream | null>(null);
export const remote = signal<Record<string, MediaStream>>({});
export const states = signal<Record<string, RTCPeerConnectionState>>({});
export const speaking = signal<Record<string, boolean>>({});

// ---- what each person likes, remembered in this browser ----

function remembered<T>(key: string, fallback: T) {
	const s = signal<T>(JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback);
	s.subscribe(v => localStorage.setItem(key, JSON.stringify(v)));
	return s;
}
/** Lower the video while someone talks. */
export const duck = remembered("watch.duck", true);
/** The microphone is only on while a button or V is held. */
export const pushToTalk = remembered("watch.ptt", false);
/** How loud each person is, from 0 to 2, by identity. */
export const volumes = remembered<Record<string, number>>("watch.volumes", {});
export const volumeOf = (id: string) => volumes.value[members.value.find(m => m.cid === id)?.uid ?? ""] ?? 1;

/** Someone else is talking, or was a moment ago. Short pauses do not count as silence. */
export const talking = signal(false);
let quiet: ReturnType<typeof setTimeout> | undefined;
effect(() => {
	if (Object.entries(speaking.value).some(([id, on]) => on && volumeOf(id) > 0)) {
		clearTimeout(quiet);
		quiet = undefined;
		talking.value = true;
	} else if (talking.peek()) quiet ??= setTimeout(() => ((quiet = undefined), (talking.value = false)), 1200);
});

// A media element cannot go above 100%, and on iPhones it ignores its volume. Then the sound takes another way.
const fixed = (() => {
	const a = document.createElement("audio");
	a.volume = 0.5;
	return a.volume !== 0.5;
})();
export const boosted = (v: number) => v > 1 || (fixed && v !== 1);

interface Peer {
	pc: RTCPeerConnection;
	/** The side that made the first offer also repairs the connection. */
	caller: boolean;
	stream: MediaStream;
	gain?: GainNode;
	early: RTCIceCandidateInit[];
	stop: () => void;
}
type Signal = { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit };

const peers = new Map<string, Peer>();
// Messages from one person are handled strictly one after another.
const chains = new Map<string, Promise<void>>();
let ice: RTCConfiguration = {};
let audio: MediaStreamTrack | null = null;
let video: MediaStreamTrack | null = null;
let ctx: AudioContext | null = null;

function micError(e: unknown): string {
	const n = (e as DOMException)?.name;
	if (n === "NotAllowedError") return "Access is blocked. Allow it from the icon next to the address bar, then try again.";
	if (n === "NotFoundError") return "No device was found.";
	if (n === "NotReadableError") return "It is in use by another app.";
	return "It could not be started.";
}

async function openMic(): Promise<boolean> {
	try {
		const s = await navigator.mediaDevices.getUserMedia({
			audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
		audio = s.getAudioTracks()[0];
		audio.onended = () => {
			audio = null;
			if (active.value === "yes") publish({ mic: false });
		};
		return true;
	} catch (e) {
		toast(`Microphone: ${micError(e)}`, true);
		return false;
	}
}

export async function join(): Promise<void> {
	if (active.value !== "no") return;
	active.value = "joining";
	try {
		ice = await api.ice();
		ctx = new AudioContext();
		// Without a microphone you can still join and listen.
		const mic = await openMic();
		if ((active.value as string) !== "joining") return cleanup();
		if (audio) audio.enabled = !pushToTalk.value;
		mine.value = { mic: mic && !pushToTalk.value, cam: false, screen: false };
		active.value = "yes";
		announce();
	} catch (e) {
		cleanup();
		oops(e);
	}
}

/** Joins on the server. If it says no, for example because the call is full, gives up again. */
function announce(): void {
	send({ t: "callJoin", state: mine.value });
	setTimeout(() => {
		if (active.value === "yes" && self.value && !self.value.call) cleanup();
	}, 5000);
}

export function hangUp(): void {
	if (active.value === "yes") send({ t: "callLeave" });
	cleanup();
}

function cleanup(): void {
	for (const id of [...peers.keys()]) drop(id);
	audio?.stop();
	video?.stop();
	audio = video = null;
	ctx?.close();
	ctx = null;
	localVideo.value = null;
	mine.value = { mic: false, cam: false, screen: false };
	active.value = "no";
}

function publish(patch: Partial<CallState>): void {
	mine.value = { ...mine.value, ...patch };
	sendCallState(mine.value);
}

function sender(p: Peer, kind: "audio" | "video"): RTCRtpSender | undefined {
	return p.pc.getTransceivers().find(t => t.receiver.track.kind === kind)?.sender;
}

export async function toggleMic(): Promise<void> {
	if (!audio) {
		if (!(await openMic())) return;
		for (const p of peers.values()) sender(p, "audio")?.replaceTrack(audio).catch(() => {});
		return publish({ mic: true });
	}
	audio.enabled = !audio.enabled;
	publish({ mic: audio.enabled });
}

let held = false;
/** Push to talk: on while the button is held. */
export async function talk(on: boolean): Promise<void> {
	if (active.value !== "yes" || held === on) return;
	held = on;
	if (!audio) {
		if (!on || !(await openMic())) return;
		for (const p of peers.values()) sender(p, "audio")?.replaceTrack(audio).catch(() => {});
	}
	// Let go while the browser was still asking for the microphone.
	audio!.enabled = held;
	if (mine.value.mic !== held) publish({ mic: held });
}
export function setPushToTalk(on: boolean): void {
	pushToTalk.value = on;
	held = false;
	if (on && audio) {
		audio.enabled = false;
		publish({ mic: false });
	}
}

/** Camera and screen share one video slot, so switching never renegotiates. */
async function setVideo(source: "cam" | "screen" | null): Promise<void> {
	let next: MediaStreamTrack | null = null;
	if (source) {
		try {
			const s =
				source === "cam"
					? await navigator.mediaDevices.getUserMedia({
							video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 }, facingMode: "user" },
						})
					: await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } } });
			next = s.getVideoTracks()[0];
		} catch (e) {
			// Closing the screen picker is not an error.
			if (source === "cam" || (e as DOMException)?.name !== "NotAllowedError")
				toast(`${source === "cam" ? "Camera" : "Screen"}: ${micError(e)}`, true);
			return;
		}
		if (active.value !== "yes") return next.stop();
		next.onended = () => {
			if (video === next) setVideo(null);
		};
	}
	video?.stop();
	video = next;
	localVideo.value = next && new MediaStream([next]);
	publish({ cam: source === "cam", screen: source === "screen" });
	for (const p of peers.values()) attachVideo(p);
}
export const toggleCam = () => setVideo(mine.value.cam ? null : "cam");
export const toggleScreen = () => setVideo(mine.value.screen ? null : "screen");
export const canShare = !!navigator.mediaDevices && "getDisplayMedia" in navigator.mediaDevices;

async function attachVideo(p: Peer): Promise<void> {
	const s = sender(p, "video");
	if (!s) return;
	try {
		await s.replaceTrack(video);
		const params = s.getParameters();
		if (!params.encodings?.length) return;
		params.encodings[0].maxBitrate = mine.value.screen ? 1_800_000 : 600_000;
		await s.setParameters(params);
	} catch {
		// The connection closed meanwhile.
	}
}

function create(id: string, caller: boolean): Peer {
	drop(id);
	const pc = new RTCPeerConnection(ice);
	const p: Peer = { pc, caller, stream: new MediaStream(), early: [], stop: () => {} };
	peers.set(id, p);
	const say = (data: Signal) => send({ t: "signal", to: id, data });
	pc.onicecandidate = e => e.candidate && say({ ice: e.candidate.toJSON() });
	pc.ontrack = e => {
		p.stream.addTrack(e.track);
		if (e.track.kind === "audio") p.stop = listen(id, p);
		// A new object, so that the video element notices the added track.
		p.stream = new MediaStream(p.stream.getTracks());
		remote.value = { ...remote.value, [id]: p.stream };
	};
	pc.onconnectionstatechange = () => {
		states.value = { ...states.value, [id]: pc.connectionState };
		if (pc.connectionState === "failed" && p.caller) offer(id, p, true).catch(() => {});
	};
	return p;
}

async function offer(id: string, p: Peer, iceRestart = false): Promise<void> {
	await p.pc.setLocalDescription(await p.pc.createOffer({ iceRestart }));
	send({ t: "signal", to: id, data: { sdp: p.pc.localDescription!.toJSON() } });
}

async function call(id: string): Promise<void> {
	const p = create(id, true);
	// Both slots exist from the start, even when they are still empty.
	p.pc.addTransceiver(audio ?? "audio", { direction: "sendrecv" });
	p.pc.addTransceiver(video ?? "video", { direction: "sendrecv" });
	await offer(id, p);
}

async function onSignal(id: string, data: Signal): Promise<void> {
	if (active.value !== "yes") return;
	let p = peers.get(id);
	if (data.sdp?.type === "offer") {
		p ??= create(id, false);
		await p.pc.setRemoteDescription(data.sdp);
		// Use the slots that the offer brought. Adding our own would leave them unconnected.
		for (const t of p.pc.getTransceivers()) {
			t.direction = "sendrecv";
			await t.sender.replaceTrack(t.receiver.track.kind === "audio" ? audio : video);
		}
		await p.pc.setLocalDescription();
		send({ t: "signal", to: id, data: { sdp: p.pc.localDescription!.toJSON() } });
		attachVideo(p);
	} else if (data.sdp && p) {
		await p.pc.setRemoteDescription(data.sdp);
		attachVideo(p);
	} else if (data.ice && p) {
		if (!p.pc.remoteDescription) p.early.push(data.ice);
		else await p.pc.addIceCandidate(data.ice).catch(() => {});
		return;
	}
	if (p) for (const c of p.early.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
}

function drop(id: string): void {
	const p = peers.get(id);
	if (!p) return;
	peers.delete(id);
	chains.delete(id);
	p.stop();
	p.pc.close();
	for (const s of [remote, states, speaking] as { value: Record<string, unknown> }[]) {
		const { [id]: _, ...rest } = s.value;
		s.value = rest;
	}
}

/** Lights up the tile of whoever is talking. */
function listen(id: string, p: Peer): () => void {
	if (!ctx) return () => {};
	const node = ctx.createAnalyser();
	node.fftSize = 512;
	const source = ctx.createMediaStreamSource(p.stream);
	source.connect(node);
	const gain = ctx.createGain();
	gain.gain.value = 0;
	source.connect(gain).connect(ctx.destination);
	p.gain = gain;
	volumes.value = { ...volumes.value };
	const buf = new Float32Array(node.fftSize);
	const timer = setInterval(() => {
		node.getFloatTimeDomainData(buf);
		const loud = Math.sqrt(buf.reduce((a, x) => a + x * x, 0) / buf.length) > 0.02;
		if (!!speaking.value[id] !== loud) speaking.value = { ...speaking.value, [id]: loud };
	}, 200);
	return () => {
		clearInterval(timer);
		source.disconnect();
		gain.disconnect();
	};
}

callHook.on = e => {
	if (e.t === "reset") {
		// The connection to the server was renewed, and with it every id. Start the call over.
		if (active.value !== "yes") return;
		for (const id of [...peers.keys()]) drop(id);
		announce();
	} else if (e.t === "callPeers") {
		for (const id of e.peers) call(id).catch(oops);
	} else {
		const prev = chains.get(e.from) ?? Promise.resolve();
		chains.set(
			e.from,
			prev.then(() => onSignal(e.from, e.data as Signal)).catch(err => console.error("call signal failed:", err)),
		);
	}
};

effect(() => {
	for (const [id, p] of peers) {
		const v = volumeOf(id);
		if (p.gain) p.gain.gain.value = boosted(v) ? v : 0;
	}
});

effect(() => {
	const inCall = new Set(members.value.filter(m => m.call).map(m => m.cid));
	untracked(() => {
		for (const id of [...peers.keys()]) if (!inCall.has(id)) drop(id);
	});
});
