import crypto from "node:crypto";
import {
	type Action, type Media, type Perms, type Playback, type QueueItem, type QueueMode, type Role,
	type ReadyCheck, type RoomState, type SettingsPatch, type Visibility, DEFAULT_PERMS, MAX_QUEUE, positionAt, SKIP_KINDS, type SkipKind,
} from "../../shared/protocol.ts";
import { cleanText } from "./auth.ts";
import { enough, type Progress } from "./convert.ts";
import { HttpError } from "./errors.ts";

/** What is written to the database. */
export interface Saved {
	id: string;
	owner: string;
	permanent: boolean;
	title: string;
	visibility: Visibility;
	pass: string | null;
	mode: QueueMode;
	autoSkip: boolean;
	skipKinds?: SkipKind[];
	about?: string;
	perms: Perms;
	roles: Record<string, Role>;
	current: QueueItem | null;
	play: Playback;
	queue: QueueItem[];
	/** Who may enter while the room is private: names by identity. */
	allowed?: Record<string, string>;
	/** Unused invites. Only hashes, so that nobody who reads the database can use them. */
	invites?: { hash: string; until: number }[];
}

const MODES: QueueMode[] = ["queue", "vote", "loop", "repeat", "dj"];
export const VISIBILITIES: Visibility[] = ["public", "unlisted", "private"];
/** Players learn about new parts some seconds late, so rooms stay this far behind a running conversion. */
const BEHIND = 15;
const COUNTDOWN = 3000;
const INVITE_MS = 7 * 86_400_000;
const MAX_INVITES = 50;
const MAX_ALLOWED = 500;
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const newId = () => crypto.randomBytes(6).toString("base64url");

export function blankRoom(id: string, owner: string, title: string, visibility: Visibility, permanent: boolean): Saved {
	return {
		id, owner, permanent, title, visibility,
		pass: null,
		mode: "queue",
		autoSkip: true,
		perms: { ...DEFAULT_PERMS },
		roles: {},
		current: null,
		play: { playing: false, pos: 0, at: Date.now(), rate: 1 },
		queue: [],
	};
}

/** The rules of one room. Knows nothing about sockets; calls `changed` after every change. */
export class Room {
	s: Saved;
	skipVotes = new Set<string>();
	private endedVotes = new Set<string>();
	/** Distinct people present, kept up to date by the hub. */
	present = new Set<string>();
	ready: ReadyCheck | undefined;
	private readyTimer: NodeJS.Timeout | undefined;
	private timer: NodeJS.Timeout | undefined;
	private changed: () => void;
	private converting: (ref: string) => Progress | null;

	constructor(saved: Saved, changed: () => void, converting: (ref: string) => Progress | null = () => null) {
		this.s = { ...saved, perms: { ...DEFAULT_PERMS, ...saved.perms } };
		// Nobody is watching yet, so the clock must not run.
		this.s.play = { ...saved.play, playing: false, wait: undefined, at: Date.now() };
		this.changed = changed;
		this.converting = converting;
	}

	state(): RoomState {
		const { pass, roles, owner, allowed, invites, ...rest } = this.s;
		return { ...rest, locked: pass !== null, skipVotes: [...this.skipVotes], skipNeeded: this.majority(), ready: this.ready };
	}

	roleOf(uid: string, account: boolean): Role {
		if (uid === this.s.owner) return 4;
		return this.s.roles[uid] ?? (account ? 1 : 0);
	}

	can(role: Role, action: Action): boolean {
		return role >= this.s.perms[action];
	}

	// ---- private rooms ----

	admits(uid: string): boolean {
		const s = this.s;
		return s.visibility !== "private" || uid === s.owner || (s.roles[uid] ?? 0) >= 2 || Object.hasOwn(s.allowed ?? {}, uid);
	}
	allow(uid: string, name: string): void {
		if (uid === this.s.owner) return;
		const list = this.s.allowed ?? {};
		if (!Object.hasOwn(list, uid) && Object.keys(list).length >= MAX_ALLOWED)
			throw new HttpError(400, "The list of allowed people is full. Remove somebody first.");
		this.s.allowed = { ...list, [uid]: name };
		this.changed();
	}
	/** Takes away the permission to enter, and a role with it, because roles open the door too. */
	disallow(uid: string): void {
		const { [uid]: _, ...rest } = this.s.allowed ?? {};
		this.s.allowed = rest;
		delete this.s.roles[uid];
		this.changed();
	}
	private freshInvites() {
		return (this.s.invites ?? []).filter(i => i.until > Date.now());
	}
	get openInvites(): number {
		return this.freshInvites().length;
	}
	newInvite(): string {
		const code = crypto.randomBytes(16).toString("base64url");
		this.s.invites = [...this.freshInvites().slice(1 - MAX_INVITES), { hash: sha(code), until: Date.now() + INVITE_MS }];
		this.changed();
		return code;
	}
	/** An invite lets one person in. After that it is worthless, also when it was passed on. */
	useInvite(code: string, uid: string, name: string): boolean {
		const hash = sha(code);
		const fresh = this.freshInvites();
		if (!fresh.some(i => i.hash === hash)) return false;
		this.allow(uid, name);
		this.s.invites = fresh.filter(i => i.hash !== hash);
		return true;
	}
	cancelInvites(): void {
		this.s.invites = [];
		this.changed();
	}

	/** A guest signed in: everything this room knows about them now belongs to the account. */
	reassign(from: string, to: string): void {
		const s = this.s;
		if (s.owner === from) s.owner = to;
		if (Object.hasOwn(s.roles, from)) {
			s.roles[to] = Math.max(s.roles[from], s.roles[to] ?? 0) as Role;
			delete s.roles[from];
		}
		if (s.allowed && Object.hasOwn(s.allowed, from)) {
			const { [from]: name, ...rest } = s.allowed;
			s.allowed = { ...rest, [to]: name };
		}
		this.changed();
	}

	private majority(): number {
		return Math.max(1, Math.ceil(this.present.size / 2));
	}

	private touch(): void {
		this.schedule();
		this.changed();
	}

	private schedule(): void {
		clearTimeout(this.timer);
		const { current, play } = this.s;
		if (!current || !(play.playing || play.wait)) return;
		const c = this.converting(current.ref);
		const pos = positionAt(play, Date.now());
		const until = (end: number) => (Math.max(0, end - pos) / play.rate) * 1000;
		if (play.wait) this.timer = setTimeout(() => this.follow(), 1000);
		else if (c) this.timer = setTimeout(() => this.follow(), until(c.ready - BEHIND) + 200);
		else if (current.duration)
			// Half a second of grace lets slower players show the last frame.
			this.timer = setTimeout(() => this.advance(false), Math.min(until(current.duration) + 500, 2 ** 31 - 1));
		this.timer?.unref();
	}

	/** Stops everyone together when the conversion is too close, and starts again when it is far enough ahead. */
	private follow(): void {
		const { current, play } = this.s;
		if (!current) return;
		const c = this.converting(current.ref);
		const pos = positionAt(play, Date.now());
		if (play.playing && c && pos >= c.ready - BEHIND) this.setPlay({ playing: false, wait: true });
		else if (play.wait && (!c || enough(c, pos))) this.setPlay({ playing: true, wait: undefined });
		else this.schedule();
	}

	private setPlay(p: Partial<Playback>): void {
		const now = Date.now();
		this.s.play = { ...this.s.play, pos: positionAt(this.s.play, now), at: now, ...p };
		this.touch();
	}

	play(): void {
		this.endReady();
		if (this.s.current && !this.s.play.playing && !this.s.play.wait) this.setPlay({ playing: true });
	}
	pause(): void {
		this.endReady();
		if (this.s.play.playing || this.s.play.wait) this.setPlay({ playing: false, wait: undefined });
	}
	// ---- is everyone ready? ----

	askReady(by: string, uid: string): void {
		if (!this.s.current) throw new HttpError(400, "Add a video first.");
		this.pause();
		this.ready = { by, uids: [uid] };
		this.checkReady();
	}
	setReady(uid: string, on: boolean): void {
		if (!this.ready || this.ready.at) return;
		const rest = this.ready.uids.filter(u => u !== uid);
		this.ready = { ...this.ready, uids: on ? [...rest, uid] : rest };
		this.checkReady();
	}
	/** Starts the countdown when everybody is ready, or right away with `now`. */
	checkReady(now = false): void {
		if (!this.ready || this.ready.at) return;
		const all = [...this.present].every(u => this.ready!.uids.includes(u));
		if (all || now) {
			this.ready = { ...this.ready, at: Date.now() + COUNTDOWN };
			this.readyTimer = setTimeout(() => this.play(), COUNTDOWN);
			this.readyTimer.unref();
		}
		this.changed();
	}
	endReady(): void {
		if (!this.ready) return;
		clearTimeout(this.readyTimer);
		this.ready = undefined;
		this.changed();
	}

	/** Returns the furthest position possible for now when `pos` has not been converted yet. */
	seek(pos: number): number | undefined {
		if (!this.s.current || !Number.isFinite(pos)) return;
		this.endedVotes.clear();
		const c = this.converting(this.s.current.ref);
		const max = c ? Math.max(0, c.ready - BEHIND) : (this.s.current.duration ?? 1e7);
		this.setPlay({ pos: Math.min(Math.max(0, pos), max) });
		return c && pos > max ? max : undefined;
	}
	rate(rate: number): void {
		if (rate >= 0.25 && rate <= 2) this.setPlay({ rate });
	}

	private start(item: QueueItem | null): void {
		this.endReady();
		this.s.current = item && { ...item, votes: [] };
		this.skipVotes.clear();
		this.endedVotes.clear();
		this.s.play = { ...this.s.play, playing: item !== null && this.present.size > 0, wait: undefined, pos: item?.start ?? 0, at: Date.now() };
		this.touch();
	}

	/** Moves on. A skip leaves "repeat" mode's current item; reaching the end replays it. */
	advance(skipped: boolean): void {
		const { mode, current, queue } = this.s;
		if ((mode === "repeat" || mode === "dj") && current && (!skipped || !queue.length)) {
			this.start(current);
			return;
		}
		if ((mode === "loop" || mode === "dj") && current) queue.push({ ...current, votes: [] });
		let next = 0;
		if (mode === "vote") queue.forEach((q, i) => q.votes.length > queue[next].votes.length && (next = i));
		this.start(queue.splice(next, 1)[0] ?? null);
	}

	add(items: Media[], by: string, next: boolean): number {
		const room = MAX_QUEUE - this.s.queue.length;
		const fresh = items.slice(0, room).map(m => ({ ...m, id: newId(), by, votes: [] }));
		if (!fresh.length) return 0;
		if (next) this.s.queue.unshift(...fresh);
		else this.s.queue.push(...fresh);
		if (!this.s.current) this.advance(true);
		else this.touch();
		return fresh.length;
	}

	private index(id: string): number {
		return this.s.queue.findIndex(q => q.id === id);
	}
	remove(id: string): void {
		const i = this.index(id);
		if (i < 0) return;
		this.s.queue.splice(i, 1);
		this.touch();
	}
	move(id: string, to: number): void {
		const i = this.index(id);
		if (i < 0 || !Number.isInteger(to)) return;
		const [item] = this.s.queue.splice(i, 1);
		this.s.queue.splice(Math.min(Math.max(0, to), this.s.queue.length), 0, item);
		this.touch();
	}
	playNow(id: string): void {
		const i = this.index(id);
		if (i < 0) return;
		const [item] = this.s.queue.splice(i, 1);
		if ((this.s.mode === "loop" || this.s.mode === "dj") && this.s.current) this.s.queue.push({ ...this.s.current, votes: [] });
		this.start(item);
	}
	edit(id: string, patch: { start?: number; subs?: string }): void {
		const item = this.s.queue[this.index(id)];
		if (!item) return;
		if (patch.start !== undefined) item.start = patch.start > 0 && patch.start < (item.duration ?? 1e6) ? patch.start : undefined;
		if (patch.subs !== undefined) item.subs = patch.subs || undefined;
		this.touch();
	}
	shuffle(): void {
		const a = this.s.queue;
		for (let i = a.length - 1; i > 0; i--) {
			const j = crypto.randomInt(i + 1);
			[a[i], a[j]] = [a[j], a[i]];
		}
		this.touch();
	}
	clear(): void {
		this.s.queue = [];
		this.touch();
	}
	vote(id: string, uid: string): void {
		const item = this.s.queue[this.index(id)];
		if (!item) return;
		item.votes = item.votes.includes(uid) ? item.votes.filter(v => v !== uid) : [...item.votes, uid];
		this.touch();
	}

	voteSkip(uid: string): void {
		if (!this.s.current) return;
		if (!this.skipVotes.delete(uid)) this.skipVotes.add(uid);
		if (this.skipVotes.size >= this.majority()) this.advance(true);
		else this.touch();
	}

	/** Players report the end themselves when the length is unknown. Half the room must agree. */
	ended(id: string, uid: string): void {
		if (this.s.current?.id !== id || this.s.current.duration || this.converting(this.s.current.ref)) return;
		this.endedVotes.add(uid);
		if (this.endedVotes.size >= this.majority()) this.advance(false);
	}

	setDuration(id: string, seconds: number): void {
		const c = this.s.current;
		// While it is being converted a player only knows the part that is ready.
		if (c?.id !== id || c.duration || this.converting(c.ref) || !(seconds > 1 && seconds < 1_000_000)) return;
		c.duration = seconds;
		this.touch();
	}

	setSubs(url: string): void {
		if (!this.s.current) return;
		this.s.current.subs = url || undefined;
		this.touch();
	}

	setPresent(uids: Iterable<string>): void {
		this.present = new Set(uids);
		for (const v of this.skipVotes) if (!this.present.has(v)) this.skipVotes.delete(v);
		if (!this.present.size) this.pause();
		// Whoever left is not waited for any more.
		else this.checkReady();
	}

	configure(patch: SettingsPatch, role: Role): void {
		const s = this.s;
		if (patch.title !== undefined) {
			const title = cleanText(patch.title, 60);
			if (!title) throw new HttpError(400, "The room needs a name.");
			s.title = title;
		}
		if (patch.visibility && VISIBILITIES.includes(patch.visibility)) s.visibility = patch.visibility;
		if (patch.mode && MODES.includes(patch.mode)) s.mode = patch.mode;
		if (typeof patch.autoSkip === "boolean") s.autoSkip = patch.autoSkip;
		if (Array.isArray(patch.skipKinds)) s.skipKinds = SKIP_KINDS.filter(k => patch.skipKinds!.includes(k));
		if (patch.about !== undefined) s.about = cleanText(patch.about, 300) || undefined;
		for (const [k, v] of Object.entries(patch.perms ?? {})) {
			if (!Object.hasOwn(DEFAULT_PERMS, k)) continue;
			const key = k as Action;
			// Moderation powers never go below "Trusted", and nobody can lock themselves out.
			const min = key === "kick" || key === "settings" ? 2 : 0;
			if (Number.isInteger(v) && v >= min && v <= role && s.perms[key] <= role) s.perms[key] = v;
		}
		this.touch();
	}

	setRole(target: { uid: string; role: Role; account: boolean }, role: Role, actor: Role): void {
		if (target.role >= actor || role >= actor || !Number.isInteger(role) || role < 0)
			throw new HttpError(403, "You cannot change that person's role.");
		if (role <= (target.account ? 1 : 0)) delete this.s.roles[target.uid];
		else this.s.roles[target.uid] = role;
		this.touch();
	}

	stop(): void {
		clearTimeout(this.readyTimer);
		clearTimeout(this.timer);
	}
}
