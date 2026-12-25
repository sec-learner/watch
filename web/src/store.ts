import { ding } from "./prefs.ts";
import { computed, signal } from "@preact/signals";
import {
	type Action, type CallState, type ChatLine, type ClientMsg, type Door, type ErrorCode, type Member, type RoomState,
	type ServerMsg, FATAL_ERRORS,
} from "../../shared/protocol.ts";
import { ensureSession, token } from "./api.ts";
import { toast } from "./ui.tsx";

export const room = signal<RoomState | null>(null);
export const members = signal<Member[]>([]);
export const chat = signal<ChatLine[]>([]);
/** Names of the people who are typing, by identity. */
export const typing = signal<Record<string, string>>({});
export const cid = signal("");
export const uid = signal("");
export const online = signal(false);
export const closed = signal<{ code: ErrorCode; message: string } | null>(null);
export const floats = signal<{ id: number; emoji: string; name: string; x: number }[]>([]);

/** The room is private and somebody inside has to let us in. */
export const waiting = signal(false);
/** Who waits and who is on the list. Only there for people who may let others in. */
export const door = signal<Door | null>(null);
/** Whether this room is on our own list of saved rooms. */
export const saved = signal(false);

export const self = computed(() => members.value.find(m => m.cid === cid.value));
export const can = (a: Action) => !!room.value && (self.value?.role ?? 0) >= room.value.perms[a];
/** Exactly one client acts for the whole room, for example to skip a sponsor. */
export const isLeader = () =>
	members.value.find(m => m.role >= (room.value?.perms.playback ?? 9))?.cid === cid.value;

let offset = 0;
let bestTrip = Number.POSITIVE_INFINITY;
export const serverNow = () => Date.now() + offset;

type CallEvent = Extract<ServerMsg, { t: "callPeers" | "signal" }> | { t: "reset" };
/** Set by the call module. */
export const callHook: { on: ((e: CallEvent) => void) | null } = { on: null };

let ws: WebSocket | null = null;
let target: { id: string; password?: string; invite?: string } | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let tries = 0;
let floatId = 0;

const typists: Record<string, ReturnType<typeof setTimeout>> = {};
function stopsTyping(id: string): void {
	clearTimeout(typists[id]);
	const { [id]: _, ...rest } = typing.value;
	typing.value = rest;
}

export function send(m: ClientMsg): void {
	if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}
export const sendCallState = (state: CallState) => send({ t: "callState", state });

export function enter(id: string, password?: string, invite?: string): void {
	leave();
	target = { id, password, invite };
	open();
}

let gotInvite: ((code: string) => void) | undefined;
/** Makes an invite that works for one person. */
export const newInvite = () =>
	new Promise<string>((done, failed) => {
		const t = setTimeout(() => failed(new Error("No answer from the server. Try again.")), 5000);
		gotInvite = code => (clearTimeout(t), done(code));
		send({ t: "invite" });
	});

export function leave(): void {
	target = null;
	clearTimeout(retry);
	ws?.close();
	ws = null;
	tries = 0;
	room.value = null;
	members.value = [];
	chat.value = [];
	typing.value = {};
	closed.value = null;
	online.value = false;
	waiting.value = false;
	door.value = null;
	saved.value = false;
}

function open(): void {
	if (!target) return;
	const t = target;
	const sock = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws`);
	ws = sock;
	let pinger: ReturnType<typeof setInterval>;
	const ping = () => send({ t: "ping", c: Date.now() });
	sock.onopen = () => {
		sock.send(JSON.stringify({ t: "hello", token: token(), room: t.id, password: t.password, invite: t.invite, knock: true } satisfies ClientMsg));
		bestTrip = Number.POSITIVE_INFINITY;
	};
	sock.onmessage = e => {
		if (sock !== ws) return;
		const m = JSON.parse(e.data) as ServerMsg;
		if (m.t === "welcome") {
			tries = 0;
			offset = m.now - Date.now();
			for (let i = 0; i < 4; i++) setTimeout(ping, i * 250);
			pinger = setInterval(ping, 20_000);
		}
		receive(m);
	};
	sock.onclose = () => {
		clearInterval(pinger);
		if (sock !== ws) return;
		online.value = false;
		if (closed.value) return;
		retry = setTimeout(open, Math.min(1000 * 2 ** tries++, 15_000) * (0.7 + Math.random() * 0.6));
	};
}
addEventListener("online", () => {
	if (target && !online.value && !closed.value) {
		clearTimeout(retry);
		ws?.close();
		open();
	}
});

function receive(m: ServerMsg): void {
	switch (m.t) {
		case "welcome":
			cid.value = m.cid;
			uid.value = m.uid;
			members.value = m.members;
			chat.value = m.chat;
			room.value = m.room;
			saved.value = m.saved;
			waiting.value = false;
			online.value = true;
			callHook.on?.({ t: "reset" });
			break;
		case "pong": {
			// The quickest round trip gives the most accurate clock.
			const trip = Date.now() - m.c;
			if (trip <= bestTrip) {
				bestTrip = trip;
				offset = m.now + trip / 2 - Date.now();
			}
			bestTrip += 5;
			break;
		}
		case "room":
			room.value = m.room;
			break;
		case "members":
			members.value = m.members;
			break;
		case "chat":
			chat.value = [...chat.value.slice(-199), m.line];
			if (m.line.uid) stopsTyping(m.line.uid);
			if (m.line.uid && m.line.uid !== uid.value) ding();
			break;
		case "typing":
			stopsTyping(m.uid);
			typing.value = { ...typing.value, [m.uid]: m.name };
			typists[m.uid] = setTimeout(() => stopsTyping(m.uid), 4000);
			break;
		case "react": {
			const f = { id: ++floatId, emoji: m.emoji, name: m.name, x: 5 + Math.random() * 85 };
			floats.value = [...floats.value.slice(-30), f];
			setTimeout(() => (floats.value = floats.value.filter(x => x.id !== f.id)), 3000);
			break;
		}
		case "waiting":
			tries = 0;
			waiting.value = true;
			break;
		case "door":
			if (m.waiting.length > (door.value?.waiting.length ?? 0)) ding("knock");
			door.value = m;
			break;
		case "invite":
			gotInvite?.(m.code);
			break;
		case "callPeers":
		case "signal":
			callHook.on?.(m);
			break;
		case "error":
			if (m.code === "auth" && target) {
				// Expired guest: get a new identity and come back.
				const { id, password, invite } = target;
				closed.value = m;
				ensureSession().then(() => enter(id, password, invite), () => {});
			} else if (FATAL_ERRORS.includes(m.code)) closed.value = m;
			else toast(m.message, true);
	}
}
