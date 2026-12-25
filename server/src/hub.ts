import crypto from "node:crypto";
import type { WebSocket } from "ws";
import {
	type Action, type CallState, type ChatLine, type ClientMsg, type ErrorCode, type Member, type MemberStatus,
	type Role, type RoomSummary, type ServerMsg, FATAL_ERRORS, MAX_CALL, REACTIONS,
} from "../../shared/protocol.ts";
import { checkRoomPassword, cleanText, findSession, hashRoomPassword, type Session } from "./auth.ts";
import { db } from "./db.ts";
import { HttpError } from "./errors.ts";
import { allow } from "./limits.ts";
import { cleanMedia, isOwnMedia } from "./media.ts";
import { converting, thumbOf } from "./uploads.ts";
import { Room, type Saved } from "./room.ts";

const EMPTY_TTL = 30 * 60_000;
const BAN_MS = 10 * 60_000;
const MAX_MEMBERS = 100;
export const MAX_OWN = 20;
/** People who can wait in front of a private room at once. */
const MAX_WAITING = 20;
const MAX_SAVED = 100;
/** Messages kept per room. */
const KEEP_CHAT = 100;

interface Conn {
	cid: string;
	ws: WebSocket;
	session: Session;
	live: Live;
	status: MemberStatus;
	call: CallState | null;
}

/** Somebody who waits in front of a private room. */
interface Knock {
	uid: string;
	name: string;
	account: boolean;
	answer: (a: "yes" | "no" | "gone") => void;
}

/** A room that is loaded in memory, together with everyone connected to it. */
interface Live {
	room: Room;
	conns: Map<string, Conn>;
	chat: ChatLine[];
	bans: Map<string, number>;
	knocks: Set<Knock>;
	emptySince: number;
	dirty: boolean;
	chatDirty: boolean;
	queued: boolean;
}

const q = {
	get: db.prepare("SELECT data FROM rooms WHERE id = ?"),
	put: db.prepare(
		`INSERT INTO rooms (id, owner, permanent, data, updated) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET data = excluded.data, permanent = excluded.permanent, updated = excluded.updated`,
	),
	drop: db.prepare("DELETE FROM rooms WHERE id = ?"),
	getChat: db.prepare("SELECT lines FROM chats WHERE room = ?"),
	putChat: db.prepare("INSERT INTO chats (room, lines) VALUES (?, ?) ON CONFLICT(room) DO UPDATE SET lines = excluded.lines"),
	mine: db.prepare("SELECT data FROM rooms WHERE owner = ? AND permanent = 1 ORDER BY updated DESC"),
	publicRooms: db.prepare(
		`SELECT data FROM rooms WHERE permanent = 1 AND json_extract(data, '$.visibility') = 'public'
		 ORDER BY updated DESC LIMIT 60`,
	),
	saved: db.prepare("SELECT data FROM rooms JOIN saved_rooms ON room = id WHERE uid = ? ORDER BY at DESC"),
	isSaved: db.prepare("SELECT 1 FROM saved_rooms WHERE uid = ? AND room = ?"),
	countSaved: db.prepare("SELECT count(*) AS n FROM saved_rooms WHERE uid = ?"),
	save: db.prepare("INSERT OR IGNORE INTO saved_rooms (uid, room, at) VALUES (?, ?, ?)"),
	unsave: db.prepare("DELETE FROM saved_rooms WHERE uid = ? AND room = ?"),
	// Every mention of a person inside the data is a quoted string.
	about: db.prepare("SELECT id FROM rooms WHERE instr(data, ?) > 0"),
	moveSaved: db.prepare("UPDATE OR IGNORE saved_rooms SET uid = ? WHERE uid = ?"),
	stale: db.prepare("DELETE FROM rooms WHERE permanent = 0 AND updated < ?"),
};

const rooms = new Map<string, Live>();
const rid = () => crypto.randomBytes(6).toString("base64url");

function save(l: Live): void {
	l.dirty = false;
	const s = l.room.s;
	q.put.run(s.id, s.owner, s.permanent ? 1 : 0, JSON.stringify(s), Date.now());
	if (!l.chatDirty) return;
	l.chatDirty = false;
	// "X joined" and the like only matter to those who are there.
	q.putChat.run(s.id, JSON.stringify(l.chat.filter(c => c.uid).slice(-KEEP_CHAT)));
}

function mount(saved: Saved): Live {
	const live: Live = {
		room: new Room(saved, () => changed(live), converting),
		conns: new Map(),
		chat: JSON.parse((q.getChat.get(saved.id) as { lines: string } | undefined)?.lines ?? "[]"),
		bans: new Map(),
		knocks: new Set(),
		emptySince: Date.now(),
		dirty: false,
		chatDirty: false,
		queued: false,
	};
	rooms.set(saved.id, live);
	return live;
}

export function createRoom(saved: Saved): void {
	if (find(saved.id)) throw new HttpError(409, "That room link is already taken.");
	save(mount(saved));
}

export function find(id: string): Live | null {
	const l = rooms.get(id);
	if (l) return l;
	const row = q.get.get(id) as { data: string } | undefined;
	return row ? mount(JSON.parse(row.data)) : null;
}

function drop(l: Live): void {
	for (const k of l.knocks) k.answer("gone");
	l.room.stop();
	rooms.delete(l.room.s.id);
}

export function deleteRoom(id: string, uid: string): void {
	const l = find(id);
	if (!l || l.room.s.owner !== uid) throw new HttpError(404, "Room not found.");
	for (const c of l.conns.values()) fail(c.ws, "no_room", "This room was deleted by its owner.");
	drop(l);
	q.drop.run(id);
}

function summary(s: Saved): RoomSummary {
	const l = rooms.get(s.id);
	const cur = l ? l.room.s.current : s.current;
	const hide = s.pass !== null;
	return {
		id: s.id,
		title: l?.room.s.title ?? s.title,
		locked: hide,
		permanent: s.permanent,
		users: l?.room.present.size ?? 0,
		playing: hide ? null : (cur?.title ?? null),
		thumb: hide ? undefined : cur?.thumb,
		private: (l?.room.s.visibility ?? s.visibility) === "private" || undefined,
	};
}

export function publicRooms(): RoomSummary[] {
	const list = new Map<string, Saved>();
	for (const l of rooms.values()) {
		const s = l.room.s;
		if (s.visibility === "public" && (s.permanent || l.conns.size)) list.set(s.id, s);
	}
	for (const r of q.publicRooms.all() as { data: string }[]) {
		const s: Saved = JSON.parse(r.data);
		// The copy in memory is newer: it may have been made unlisted a moment ago.
		if (!rooms.has(s.id)) list.set(s.id, s);
	}
	return [...list.values()].map(summary).sort((a, b) => b.users - a.users).slice(0, 60);
}

export function roomsOf(uid: string): RoomSummary[] {
	return (q.mine.all(uid) as { data: string }[]).map(r => {
		const s: Saved = JSON.parse(r.data);
		return summary(rooms.get(s.id)?.room.s ?? s);
	});
}

/** Rooms of others that this person saved. Whoever may not enter any more does not see the room either. */
export function savedRooms(uid: string): RoomSummary[] {
	return (q.saved.all(uid) as { data: string }[]).flatMap(r => {
		const s: Saved = JSON.parse(r.data);
		return (rooms.get(s.id)?.room ?? new Room(s, () => {})).admits(uid) ? [summary(s)] : [];
	});
}

/** The owner keeps the room itself, everyone else puts it on their own list. */
export function saveRoom(id: string, s: Session): void {
	const l = rooms.get(id);
	// Only from inside, so that nobody can find out which rooms exist.
	if (!l?.room.present.has(s.uid)) throw new HttpError(404, "Room not found.");
	const r = l.room.s;
	if (r.owner === s.uid) {
		if (r.permanent) return;
		if (!s.user_id) throw new HttpError(401, "Sign in first, then start a room to save it.");
		if (roomsOf(s.uid).length >= MAX_OWN) throw new HttpError(400, `You already have ${MAX_OWN} rooms.`);
		r.permanent = true;
		save(l);
		changed(l);
		return;
	}
	if (!r.permanent) throw new HttpError(400, "This room closes after everyone leaves. Only its owner can save it.");
	if ((q.countSaved.get(s.uid) as { n: number }).n >= MAX_SAVED) throw new HttpError(400, "Your list of saved rooms is full.");
	q.save.run(s.uid, id, Date.now());
}
export const unsaveRoom = (id: string, uid: string) => void q.unsave.run(uid, id);

/** Hands the rooms of a guest, and the places on lists of others, to the account they signed in to. */
export function claimRooms(from: string, to: string): void {
	const ids = new Set((q.about.all(JSON.stringify(from)) as { id: string }[]).map(r => r.id));
	for (const l of rooms.values()) if (l.room.s.owner === from || l.room.present.has(from) || Object.hasOwn(l.room.s.allowed ?? {}, from)) ids.add(l.room.s.id);
	for (const id of ids) {
		const l = find(id);
		if (!l) continue;
		l.room.reassign(from, to);
		save(l);
		sendMembers(l);
	}
	q.moveSaved.run(to, from);
}

export const stats = () => ({
	rooms: rooms.size,
	connections: [...rooms.values()].reduce((n, l) => n + l.conns.size, 0),
	calls: [...rooms.values()].reduce((n, l) => n + [...l.conns.values()].filter(c => c.call).length, 0),
});

// ---- sending ----

function send(ws: WebSocket, msg: ServerMsg): void {
	if (ws.readyState !== ws.OPEN) return;
	// A client that stopped reading would otherwise fill our memory.
	if (ws.bufferedAmount > 2_000_000) ws.terminate();
	else ws.send(JSON.stringify(msg));
}
function broadcast(l: Live, msg: ServerMsg): void {
	for (const c of l.conns.values()) send(c.ws, msg);
}
function fail(ws: WebSocket, code: ErrorCode, message: string): void {
	send(ws, { t: "error", code, message });
	if (FATAL_ERRORS.includes(code)) ws.close(4000, code);
}

/** Several changes in one tick become one update. */
function changed(l: Live): void {
	l.dirty = true;
	if (l.queued) return;
	l.queued = true;
	queueMicrotask(() => {
		l.queued = false;
		broadcast(l, { t: "room", room: l.room.state() });
	});
}

const roleOf = (c: Conn): Role => c.live.room.roleOf(c.session.uid, c.session.user_id !== null);

function members(l: Live): Member[] {
	return [...l.conns.values()].map(c => ({
		cid: c.cid,
		uid: c.session.uid,
		name: c.session.name,
		role: roleOf(c),
		status: c.status,
		call: c.call,
	}));
}
const sendMembers = (l: Live) => broadcast(l, { t: "members", members: members(l) });

/** Tells those who may open the door who waits, and who is on the list. */
function sendDoor(l: Live, only?: Conn): void {
	const waiting = new Map([...l.knocks].map(k => [k.uid, { uid: k.uid, name: k.name, account: k.account }]));
	const msg: ServerMsg = {
		t: "door",
		waiting: [...waiting.values()],
		allowed: Object.entries(l.room.s.allowed ?? {}).map(([uid, name]) => ({ uid, name })),
		invites: l.room.openInvites,
	};
	for (const c of only ? [only] : l.conns.values()) if (l.room.can(roleOf(c), "kick")) send(c.ws, msg);
}

/** Waits until somebody inside answers. */
function knock(l: Live, ws: WebSocket, s: Session): Promise<"yes" | "no" | "gone"> {
	return new Promise(done => {
		const k: Knock = {
			uid: s.uid,
			name: s.name,
			account: s.user_id !== null,
			answer: a => {
				if (!l.knocks.delete(k)) return;
				ws.off("close", gone);
				sendDoor(l);
				done(a);
			},
		};
		const gone = () => k.answer("gone");
		ws.on("close", gone);
		l.knocks.add(k);
		send(ws, { t: "waiting" });
		sendDoor(l);
	});
}

/** Disconnects every device of one person. */
function putOut(l: Live, uid: string): void {
	for (const x of [...l.conns.values()])
		if (x.session.uid === uid) {
			fail(x.ws, "kicked", "You were removed from this room.");
			leave(x);
		}
}

function pushChat(l: Live, line: Omit<ChatLine, "id" | "at">): void {
	const full = { ...line, id: rid(), at: Date.now() };
	l.chat.push(full);
	if (l.chat.length > KEEP_CHAT * 2) l.chat.shift();
	if (line.uid) l.chatDirty = true;
	broadcast(l, { t: "chat", line: full });
}
const note = (l: Live, text: string) => pushChat(l, { text });

/** Applies a new display name to every open connection of that person. */
export function renamed(uid: string, name: string): void {
	for (const l of rooms.values()) {
		let hit = false;
		for (const c of l.conns.values()) {
			if (c.session.uid !== uid) continue;
			c.session.name = name;
			hit = true;
		}
		if (hit) sendMembers(l);
	}
}

// ---- receiving ----

export function accept(ws: WebSocket, ip: string): void {
	let conn: Conn | null = null;
	let greeted = false;
	let alive = true;
	const key = `ws:${rid()}`;

	const greetTimer = setTimeout(() => !conn && ws.terminate(), 10_000);
	const beat = setInterval(() => {
		if (!alive) return ws.terminate();
		alive = false;
		ws.ping();
	}, 30_000);

	ws.on("pong", () => (alive = true));
	ws.on("error", () => ws.terminate());
	ws.on("close", () => {
		clearTimeout(greetTimer);
		clearInterval(beat);
		if (conn) leave(conn);
	});
	ws.on("message", async raw => {
		alive = true;
		if (!allow(key, 150, 1500)) return ws.terminate();
		let msg: ClientMsg;
		try {
			msg = JSON.parse(String(raw));
		} catch {
			return;
		}
		if (!msg || typeof msg !== "object") return;
		try {
			if (conn) await handle(conn, msg);
			else if (msg.t === "hello" && !greeted) {
				greeted = true;
				// From here on joining either works or closes the connection.
				clearTimeout(greetTimer);
				conn = await join(ws, msg, ip);
				// The socket may have closed while the password was being checked.
				if (conn && ws.readyState !== ws.OPEN) leave(conn);
			}
		} catch (e) {
			if (e instanceof HttpError) fail(ws, e.statusCode === 403 ? "forbidden" : "invalid", e.message);
			else {
				console.error("ws message failed:", e);
				fail(ws, "invalid", "Something went wrong.");
			}
		}
	});
}

async function join(ws: WebSocket, m: Extract<ClientMsg, { t: "hello" }>, ip: string): Promise<Conn | null> {
	const no = (code: ErrorCode, text: string) => {
		fail(ws, code, text);
		return null;
	};
	const session = findSession(String(m.token));
	if (!session) return no("auth", "Your session has expired.");
	// Short links could be found by trying many of them.
	if (!allow(`hello:${ip}`, 90, 60)) {
		fail(ws, "rate", "Too many attempts. Wait a minute.");
		ws.close();
		return null;
	}
	const id = String(m.room).toLowerCase();
	let l = find(id);
	if (!l) return no("no_room", "This room does not exist. Temporary rooms close after everyone leaves.");
	if ((l.bans.get(session.uid) ?? 0) > Date.now()) return no("kicked", "You were removed from this room.");
	const byInvite = typeof m.invite === "string" && !l.room.admits(session.uid) && l.room.useInvite(m.invite, session.uid, session.name);
	if (byInvite) sendDoor(l);
	if (!l.room.admits(session.uid)) {
		if (m.knock !== true) return no("kicked", "This room is private. Get the newest version of the app to ask to come in.");
		if (!allow(`knock:${ip}`, 10, 5) || l.knocks.size >= MAX_WAITING) return no("kicked", "Too many people are asking to come in. Try again later.");
		const answer = await knock(l, ws, session);
		if (ws.readyState !== ws.OPEN) return null;
		if (answer === "no") return no("kicked", "You were not let in.");
		l = find(id);
		if (!l) return no("no_room", "This room was closed.");
		// The list may have changed again in the meantime.
		if (!l.room.admits(session.uid)) return no("kicked", "You were not let in.");
	}
	const { pass, owner } = l.room.s;
	if (pass && session.uid !== owner) {
		if (!m.password) return no("password", "This room needs a password.");
		if (!allow(`roompass:${ip}`, 10, 10)) return no("password", "Too many attempts. Wait a minute.");
		if (!(await checkRoomPassword(String(m.password), pass))) return no("password", "Wrong password.");
		l = find(id);
		if (!l) return no("no_room", "This room was closed.");
		if (!l.room.admits(session.uid)) return no("kicked", "You were removed from this room.");
	}
	if (l.conns.size >= MAX_MEMBERS) return no("full", "This room is full.");
	if (ws.readyState !== ws.OPEN) return null;

	const c: Conn = { cid: rid(), ws, session, live: l, status: "ok", call: null };
	const firstOfPerson = !l.room.present.has(session.uid);
	l.conns.set(c.cid, c);
	present(l);
	send(ws, {
		t: "welcome",
		cid: c.cid,
		uid: session.uid,
		now: Date.now(),
		room: l.room.state(),
		members: members(l),
		chat: l.chat,
		saved: q.isSaved.get(session.uid, id) !== undefined,
	});
	sendDoor(l, c);
	sendMembers(l);
	changed(l);
	if (firstOfPerson) note(l, `${session.name} joined`);
	return c;
}

function present(l: Live): void {
	l.room.setPresent([...l.conns.values()].map(c => c.session.uid));
}

function leave(c: Conn): void {
	const l = c.live;
	if (!l.conns.delete(c.cid)) return;
	present(l);
	sendMembers(l);
	changed(l);
	if (!l.room.present.has(c.session.uid)) note(l, `${c.session.name} left`);
	if (!l.conns.size) l.emptySince = Date.now();
}

/** Only subtitle files that were uploaded here. */
function mySubs(url: unknown): void {
	if (typeof url !== "string" || (url && !(isOwnMedia(url) && url.endsWith(".vtt")))) throw new HttpError(400, "Upload the subtitle file first.");
}

const flags = (s: any): CallState => ({ mic: s?.mic === true, cam: s?.cam === true, screen: s?.screen === true });

async function handle(c: Conn, m: ClientMsg): Promise<void> {
	const l = c.live;
	const { room } = l;
	const uid = c.session.uid;
	const name = c.session.name;
	const need = (a: Action) => {
		if (!room.can(roleOf(c), a)) throw new HttpError(403, "You don't have permission to do that in this room.");
	};
	switch (m.t) {
		case "ping":
			send(c.ws, { t: "pong", c: m.c, now: Date.now() });
			break;
		case "play":
			need("playback");
			room.play();
			break;
		case "pause":
			need("playback");
			room.pause();
			break;
		case "seek":
			need("playback");
			{
				const max = room.seek(Number(m.pos));
				if (max !== undefined)
					throw new HttpError(409, `This video is still being converted. For now you can go up to ${Math.floor(max / 60)}:${String(Math.floor(max % 60)).padStart(2, "0")}.`);
			}
			break;
		case "rate":
			need("playback");
			room.rate(Number(m.rate));
			break;
		case "add": {
			need("add");
			const items = (Array.isArray(m.items) ? m.items : []).slice(0, 100).flatMap(i => cleanMedia(i) ?? []);
			for (const i of items) {
				i.duration ??= converting(i.ref)?.length || undefined;
				i.thumb ??= thumbOf(i.ref);
			}
			if (!items.length) throw new HttpError(400, "That video cannot be added.");
			const n = room.add(items, name, m.next === true);
			if (!n) throw new HttpError(400, "The queue is full.");
			note(l, n === 1 ? `${name} added “${items[0].title}”` : `${name} added ${n} videos`);
			break;
		}
		case "remove":
			need("remove");
			room.remove(m.id);
			break;
		case "move":
			need("order");
			room.move(m.id, m.to);
			break;
		case "playNow":
			need("skip");
			room.playNow(m.id);
			break;
		case "shuffle":
			need("order");
			room.shuffle();
			break;
		case "clear":
			need("remove");
			room.clear();
			break;
		case "vote":
			room.vote(m.id, uid);
			break;
		case "skip":
			need("skip");
			if (room.s.current) {
				note(l, `${name} skipped “${room.s.current.title}”`);
				room.advance(true);
			}
			break;
		case "voteSkip":
			room.voteSkip(uid);
			break;
		case "ended":
			room.ended(m.id, uid);
			break;
		case "duration":
			if (room.can(roleOf(c), "playback")) room.setDuration(m.id, Number(m.seconds));
			break;
		case "subs":
			need("add");
			mySubs(m.url);
			room.setSubs(m.url);
			break;
		case "edit":
			need("add");
			if (m.subs !== undefined) mySubs(m.subs);
			room.edit(String(m.id), { start: m.start === undefined ? undefined : Number(m.start), subs: m.subs });
			break;
		case "chat": {
			need("chat");
			const text = cleanText(m.text, 500);
			if (!text) break;
			if (!allow(`chat:${uid}`, 8, 60)) return fail(c.ws, "rate", "You are sending messages too fast.");
			const to = l.chat.find(x => x.uid && x.id === m.reply);
			pushChat(l, { uid, name, text, reply: to && { name: to.name!, text: to.text.slice(0, 120) } });
			break;
		}
		case "typing":
			if (room.can(roleOf(c), "chat") && allow(`typing:${uid}`, 5, 60))
				for (const x of l.conns.values()) if (x.session.uid !== uid) send(x.ws, { t: "typing", uid, name });
			break;
		case "ready":
			if (m.act === "yes" || m.act === "no") {
				room.setReady(uid, m.act === "yes");
				break;
			}
			need("playback");
			if (m.act === "ask") room.askReady(name, uid);
			else if (m.act === "go") room.checkReady(true);
			else room.endReady();
			break;
		case "react":
			need("chat");
			if (REACTIONS.includes(m.emoji) && allow(`react:${uid}`, 10, 120))
				broadcast(l, { t: "react", emoji: m.emoji, name });
			break;
		case "status":
			if (["ok", "buffering", "away"].includes(m.status) && m.status !== c.status) {
				c.status = m.status;
				sendMembers(l);
			}
			break;
		case "settings": {
			need("settings");
			const pw = m.patch?.password;
			const hash = typeof pw === "string" && pw ? await hashRoomPassword(pw.slice(0, 200)) : null;
			// Rights may have changed while hashing.
			need("settings");
			if (typeof pw === "string") room.s.pass = hash;
			const before = room.s.visibility;
			room.configure(m.patch ?? {}, roleOf(c));
			// Whoever is inside when the door closes belongs there.
			if (before !== "private" && room.s.visibility === "private")
				for (const x of l.conns.values()) room.allow(x.session.uid, x.session.name);
			// And nobody has to wait in front of an open one.
			for (const k of [...l.knocks]) if (room.admits(k.uid)) k.answer("yes");
			sendDoor(l);
			break;
		}
		case "role": {
			need("settings");
			const target = [...l.conns.values()].find(x => x.session.uid === m.uid);
			if (!target) throw new HttpError(400, "That person has left.");
			room.setRole(
				{ uid: m.uid, role: roleOf(target), account: target.session.user_id !== null },
				m.role,
				roleOf(c),
			);
			sendMembers(l);
			sendDoor(l);
			break;
		}
		case "kick": {
			need("kick");
			const target = l.conns.get(m.cid);
			if (!target) break;
			if (roleOf(target) >= roleOf(c)) throw new HttpError(403, "You cannot remove that person.");
			const gone = target.session.uid;
			l.bans.set(gone, Date.now() + BAN_MS);
			// In a private room they have to ask again afterwards.
			if (room.s.visibility === "private") room.disallow(gone);
			putOut(l, gone);
			sendDoor(l);
			break;
		}
		case "letIn": {
			need("kick");
			const asking = [...l.knocks].filter(k => k.uid === m.uid);
			if (!asking.length) break;
			if (m.ok === true) room.allow(m.uid, asking[0].name);
			for (const k of asking) k.answer(m.ok === true ? "yes" : "no");
			break;
		}
		case "forget": {
			need("kick");
			const who = String(m.uid);
			if (!Object.hasOwn(room.s.allowed ?? {}, who)) break;
			if (room.roleOf(who, false) >= roleOf(c)) throw new HttpError(403, "You cannot remove that person.");
			room.disallow(who);
			if (room.s.visibility === "private") putOut(l, who);
			sendDoor(l);
			break;
		}
		case "invite":
			need("kick");
			if (!allow(`invite:${uid}`, 20, 10)) return fail(c.ws, "rate", "Too many invites. Wait a minute.");
			send(c.ws, { t: "invite", code: room.newInvite() });
			sendDoor(l);
			break;
		case "cancelInvites":
			need("kick");
			room.cancelInvites();
			sendDoor(l);
			break;
		case "callJoin": {
			need("call");
			if (c.call) break;
			const peers = [...l.conns.values()].filter(x => x.call).map(x => x.cid);
			if (peers.length >= MAX_CALL) throw new HttpError(400, `Calls can have at most ${MAX_CALL} people.`);
			c.call = flags(m.state);
			// Members first, so that everyone knows the newcomer before the first offer arrives.
			sendMembers(l);
			send(c.ws, { t: "callPeers", peers });
			break;
		}
		case "callState":
			if (!c.call) break;
			c.call = flags(m.state);
			sendMembers(l);
			break;
		case "callLeave":
			if (!c.call) break;
			c.call = null;
			sendMembers(l);
			break;
		case "signal": {
			const target = l.conns.get(m.to);
			if (c.call && target?.call) send(target.ws, { t: "signal", from: c.cid, data: m.data });
			break;
		}
	}
}

// ---- housekeeping ----

export function flush(): void {
	for (const l of rooms.values()) if (l.dirty || l.chatDirty) save(l);
}

setInterval(flush, 5000).unref();
setInterval(() => {
	const now = Date.now();
	for (const l of rooms.values()) {
		for (const [u, until] of l.bans) if (until < now) l.bans.delete(u);
		if (l.conns.size || now - l.emptySince < EMPTY_TTL || (l.room.s.permanent && l.knocks.size)) continue;
		if (l.room.s.permanent) {
			if (l.dirty || l.chatDirty) save(l);
		} else q.drop.run(l.room.s.id);
		drop(l);
	}
	q.stale.run(now - 24 * 3_600_000);
	// Rooms still open must survive the cleanup above.
	for (const l of rooms.values())
		if (!l.room.s.permanent && l.conns.size) {
			l.chatDirty = true;
			save(l);
		}
}, 60_000).unref();
