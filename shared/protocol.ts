// The contract between the server, the web app and the Android app.
// The Kotlin copy lives in android/app/src/main/java/com/equzex/watch/net/Protocol.kt.

export type Role = 0 | 1 | 2 | 3 | 4;
export const ROLE_NAMES = ["Guest", "Member", "Trusted", "Moderator", "Owner"] as const;

/** Every action a room can restrict, with the lowest role allowed to do it by default. */
export const DEFAULT_PERMS = {
	playback: 0,
	skip: 2,
	add: 0,
	remove: 0,
	order: 0,
	chat: 0,
	call: 0,
	kick: 3,
	settings: 3,
} as const;
export type Action = keyof typeof DEFAULT_PERMS;
export type Perms = Record<Action, number>;

export type MediaKind = "youtube" | "vimeo" | "file" | "hls" | "dash";

export interface Media {
	kind: MediaKind;
	/** Video id for youtube/vimeo, https URL for everything else. */
	ref: string;
	title: string;
	thumb?: string;
	/** Seconds. Missing when unknown or live. */
	duration?: number;
	/** WebVTT subtitles URL. */
	subs?: string;
	/** Seconds at which it starts instead of the beginning. */
	start?: number;
}

export interface QueueItem extends Media {
	id: string;
	by: string;
	votes: string[];
}

/** `dj`: the video repeats until somebody picks another one, and nothing leaves the queue. */
export type QueueMode = "queue" | "vote" | "loop" | "repeat" | "dj";
/** Parts of YouTube videos that SponsorBlock knows, with the first three skipped by default. */
export const SKIP_KINDS = ["sponsor", "selfpromo", "interaction", "intro", "outro", "preview", "music_offtopic"] as const;
export type SkipKind = (typeof SKIP_KINDS)[number];
export const DEFAULT_SKIP: SkipKind[] = ["sponsor", "selfpromo", "interaction"];
/** `private`: only people who were let in, or who have an invite that nobody used yet. */
export type Visibility = "public" | "unlisted" | "private";

export interface Playback {
	playing: boolean;
	/** Position in seconds at server time `at` (ms). */
	pos: number;
	at: number;
	rate: number;
	/** Stopped because the video is still being converted. The server continues by itself. */
	wait?: boolean;
}

export interface RoomState {
	id: string;
	title: string;
	visibility: Visibility;
	locked: boolean;
	permanent: boolean;
	mode: QueueMode;
	autoSkip: boolean;
	/** What is skipped. Missing: the default. */
	skipKinds?: SkipKind[];
	/** What the room is about, in the words of its owner. */
	about?: string;
	perms: Perms;
	current: QueueItem | null;
	play: Playback;
	queue: QueueItem[];
	skipVotes: string[];
	skipNeeded: number;
	/** Set while the room waits for everyone to say that they are ready. */
	ready?: ReadyCheck;
}

export interface ReadyCheck {
	/** Who asked. */
	by: string;
	/** The people who are ready. */
	uids: string[];
	/** Server time (ms) at which the video starts. Set once the countdown runs. */
	at?: number;
}

export interface CallState {
	mic: boolean;
	cam: boolean;
	screen: boolean;
}

export type MemberStatus = "ok" | "buffering" | "away";

export interface Member {
	/** Connection id: unique per open tab or app. */
	cid: string;
	/** Identity: the same for every device of one account. */
	uid: string;
	name: string;
	role: Role;
	status: MemberStatus;
	call: CallState | null;
}

export interface ChatLine {
	id: string;
	at: number;
	/** Missing for system lines. */
	uid?: string;
	name?: string;
	text: string;
	/** The message this one answers. */
	reply?: { name: string; text: string };
}

export interface SettingsPatch {
	title?: string;
	visibility?: Visibility;
	mode?: QueueMode;
	autoSkip?: boolean;
	skipKinds?: SkipKind[];
	about?: string;
	perms?: Partial<Perms>;
	/** Empty string removes the password. */
	password?: string;
}

export type ClientMsg =
	/** `knock`: this client can wait in front of a private room. `invite`: a code from an invite link. */
	| { t: "hello"; token: string; room: string; password?: string; knock?: boolean; invite?: string }
	| { t: "ping"; c: number }
	| { t: "play" }
	| { t: "pause" }
	| { t: "seek"; pos: number }
	| { t: "rate"; rate: number }
	| { t: "add"; items: Media[]; next?: boolean }
	| { t: "remove"; id: string }
	| { t: "move"; id: string; to: number }
	| { t: "vote"; id: string }
	| { t: "playNow"; id: string }
	| { t: "shuffle" }
	| { t: "clear" }
	| { t: "skip" }
	| { t: "voteSkip" }
	| { t: "ended"; id: string }
	| { t: "duration"; id: string; seconds: number }
	| { t: "subs"; url: string }
	/** Changes an entry of the queue. An empty `subs` removes the subtitles. */
	| { t: "edit"; id: string; start?: number; subs?: string }
	/** `reply` is the id of an earlier message. */
	| { t: "chat"; text: string; reply?: string }
	| { t: "typing" }
	/** `ask` starts a ready check, `go` starts the countdown without waiting for the rest. */
	| { t: "ready"; act: "ask" | "yes" | "no" | "go" | "cancel" }
	| { t: "react"; emoji: string }
	| { t: "status"; status: MemberStatus }
	| { t: "settings"; patch: SettingsPatch }
	| { t: "role"; uid: string; role: Role }
	| { t: "kick"; cid: string }
	/** Private rooms: answers somebody who waits. */
	| { t: "letIn"; uid: string; ok: boolean }
	/** Private rooms: takes somebody off the list. */
	| { t: "forget"; uid: string }
	/** Asks for an invite that works for one person. */
	| { t: "invite" }
	| { t: "cancelInvites" }
	| { t: "callJoin"; state: CallState }
	| { t: "callState"; state: CallState }
	| { t: "callLeave" }
	| { t: "signal"; to: string; data: unknown };

export type ServerMsg =
	| {
			t: "welcome";
			cid: string;
			uid: string;
			now: number;
			room: RoomState;
			members: Member[];
			chat: ChatLine[];
			/** Whether this room is in the personal list of saved rooms. */
			saved: boolean;
	  }
	/** The room is private and somebody inside has to say yes. */
	| { t: "waiting" }
	/** Only sent to people who may let others in. */
	| ({ t: "door" } & Door)
	| { t: "invite"; code: string }
	| { t: "pong"; c: number; now: number }
	| { t: "room"; room: RoomState }
	| { t: "members"; members: Member[] }
	| { t: "chat"; line: ChatLine }
	| { t: "typing"; uid: string; name: string }
	| { t: "react"; emoji: string; name: string }
	/** Sent to someone who just joined the call: the people they must send an offer to. */
	| { t: "callPeers"; peers: string[] }
	| { t: "signal"; from: string; data: unknown }
	| { t: "error"; code: ErrorCode; message: string };

export interface Door {
	waiting: { uid: string; name: string; account: boolean }[];
	allowed: { uid: string; name: string }[];
	/** Invites that nobody has used yet. */
	invites: number;
}

export type ErrorCode =
	| "auth"
	| "no_room"
	| "password"
	| "kicked"
	| "forbidden"
	| "invalid"
	| "rate"
	| "full";

/** Errors after which the client must not reconnect on its own. */
export const FATAL_ERRORS: ErrorCode[] = ["auth", "no_room", "password", "kicked", "full"];

export const REACTIONS = ["😂", "❤️", "😮", "😢", "🔥", "👏"];
/** How many of them one person can have. */
export const MAX_REACTIONS = 8;
/** What the picker offers. Any other emoji can be typed. */
export const EMOJI = "😂 ❤️ 😮 😢 🔥 👏 😍 🥰 😘 😊 😎 🤣 😭 😡 😱 🤯 🥳 🤩 😴 🙄 🤔 🤗 🤭 😏 😈 💀 👻 🤡 👍 👎 🙏 👌 💪 🙌 👀 💯 🎉 ✨ 💔 💕 💖 🌹 🍿 🎬 🎵 ⚡ 😋 🤮".split(" ");

const ONE = String.raw`\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)?`;
const EMOJI_RULE = String.raw`(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|${ONE}(?:\u200D${ONE}){0,5}(?:[\u{E0020}-\u{E007E}]{1,8}\u{E007F})?)`;
const EMOJI_ALL = new RegExp(EMOJI_RULE, "gu");
const EMOJI_ONE = new RegExp(`^${EMOJI_RULE}$`, "u");

/** The different emoji in a text. */
export const emojiIn = (text: string): string[] => [...new Set(text.match(EMOJI_ALL))].slice(0, MAX_REACTIONS);
export const isEmoji = (s: unknown): s is string => typeof s === "string" && s.length <= 40 && EMOJI_ONE.test(s);
export const MAX_QUEUE = 200;
export const MAX_CALL = 6;

export interface Me {
	uid: string;
	name: string;
	account: boolean;
	email?: string;
}

export interface RoomSummary {
	id: string;
	title: string;
	locked: boolean;
	permanent: boolean;
	users: number;
	playing: string | null;
	thumb?: string;
	private?: boolean;
}

export interface Upload {
	id: string;
	name: string;
	size: number;
	url: string;
	created: number;
	expires: number | null;
	/** A picture from the video. */
	thumb?: string;
}

/** `converting` (0 to 1) is how close another format is to being watchable. `upload` is there once it can be played. */
export interface UploadState {
	offset: number;
	converting?: number;
	upload?: Upload;
}

export interface ServerInfo {
	search: boolean;
	mail: boolean;
	uploadBase: string;
	maxUpload: number;
	chunk: number;
	/** The newest Android app that can be downloaded. */
	app?: { version: string; url: string };
}

/** Where playback is right now, in seconds. */
export function positionAt(p: Playback, now: number): number {
	return p.playing ? Math.max(0, p.pos + ((now - p.at) / 1000) * p.rate) : p.pos;
}
