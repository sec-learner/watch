import crypto from "node:crypto";
import {
	type Action, type Media, type Perms, type Playback, type QueueItem, type QueueMode, type Role,
	type RoomState, type SettingsPatch, type Visibility, DEFAULT_PERMS, MAX_QUEUE, positionAt,
} from "../../shared/protocol.ts";
import { cleanText } from "./auth.ts";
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
	perms: Perms;
	roles: Record<string, Role>;
	current: QueueItem | null;
	play: Playback;
	queue: QueueItem[];
}

const MODES: QueueMode[] = ["queue", "vote", "loop", "repeat"];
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
	private timer: NodeJS.Timeout | undefined;
	private changed: () => void;

	constructor(saved: Saved, changed: () => void) {
		this.s = { ...saved, perms: { ...DEFAULT_PERMS, ...saved.perms } };
		// Nobody is watching yet, so the clock must not run.
		this.s.play = { ...saved.play, playing: false, at: Date.now() };
		this.changed = changed;
	}

	state(): RoomState {
		const { pass, roles, owner, ...rest } = this.s;
		return { ...rest, locked: pass !== null, skipVotes: [...this.skipVotes], skipNeeded: this.majority() };
	}

	roleOf(uid: string, account: boolean): Role {
		if (uid === this.s.owner) return 4;
		return this.s.roles[uid] ?? (account ? 1 : 0);
	}

	can(role: Role, action: Action): boolean {
		return role >= this.s.perms[action];
	}

	private majority(): number {
		return Math.max(1, Math.ceil(this.present.size / 2));
	}

	private touch(): void {
		clearTimeout(this.timer);
		const { current, play } = this.s;
		if (current?.duration && play.playing) {
			const left = ((current.duration - positionAt(play, Date.now())) / play.rate) * 1000;
			// Half a second of grace lets slower players show the last frame.
			this.timer = setTimeout(() => this.advance(false), Math.min(Math.max(0, left) + 500, 2 ** 31 - 1));
			this.timer.unref();
		}
		this.changed();
	}

	private setPlay(p: Partial<Playback>): void {
		const now = Date.now();
		this.s.play = { ...this.s.play, pos: positionAt(this.s.play, now), at: now, ...p };
		this.touch();
	}

	play(): void {
		if (this.s.current && !this.s.play.playing) this.setPlay({ playing: true });
	}
	pause(): void {
		if (this.s.play.playing) this.setPlay({ playing: false });
	}
	seek(pos: number): void {
		if (!this.s.current || !Number.isFinite(pos)) return;
		this.endedVotes.clear();
		this.setPlay({ pos: Math.min(Math.max(0, pos), this.s.current.duration ?? 1e7) });
	}
	rate(rate: number): void {
		if (rate >= 0.25 && rate <= 2) this.setPlay({ rate });
	}

	private start(item: QueueItem | null): void {
		this.s.current = item && { ...item, votes: [] };
		this.skipVotes.clear();
		this.endedVotes.clear();
		this.s.play = { ...this.s.play, playing: item !== null && this.present.size > 0, pos: 0, at: Date.now() };
		this.touch();
	}

	/** Moves on. A skip leaves "repeat" mode's current item; reaching the end replays it. */
	advance(skipped: boolean): void {
		const { mode, current, queue } = this.s;
		if (mode === "repeat" && current && (!skipped || !queue.length)) {
			this.start(current);
			return;
		}
		if (mode === "loop" && current) queue.push({ ...current, votes: [] });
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
		if (this.s.mode === "loop" && this.s.current) this.s.queue.push({ ...this.s.current, votes: [] });
		this.start(item);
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
		if (this.s.current?.id !== id || this.s.current.duration) return;
		this.endedVotes.add(uid);
		if (this.endedVotes.size >= this.majority()) this.advance(false);
	}

	setDuration(id: string, seconds: number): void {
		const c = this.s.current;
		if (c?.id !== id || c.duration || !(seconds > 1 && seconds < 1_000_000)) return;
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
	}

	configure(patch: SettingsPatch, role: Role): void {
		const s = this.s;
		if (patch.title !== undefined) {
			const title = cleanText(patch.title, 60);
			if (!title) throw new HttpError(400, "The room needs a name.");
			s.title = title;
		}
		if (patch.visibility === "public" || patch.visibility === "unlisted") s.visibility = patch.visibility;
		if (patch.mode && MODES.includes(patch.mode)) s.mode = patch.mode;
		if (typeof patch.autoSkip === "boolean") s.autoSkip = patch.autoSkip;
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
		clearTimeout(this.timer);
	}
}
