import { signal, useSignal, useSignalEffect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import {
	type Action, type ChatLine, type Media, type QueueItem, type QueueMode, type Role, type SettingsPatch, type SkipKind,
	DEFAULT_SKIP, positionAt, REACTIONS, ROLE_NAMES,
} from "../../shared/protocol.ts";
import { api, info, me } from "./api.ts";
import { CallBar, CallTiles, filling, MiniTiles } from "./callview.tsx";
import { duck, hangUp, talking } from "./call.ts";
import { createPlayer, type Player } from "./players.ts";
import { boost, captions, chatOver, theater } from "./prefs.ts";
import { MySettings } from "./prefs-panel.tsx";
import * as st from "./store.ts";
import { copy, job, pickFile, pickUpload, running } from "./uploads.tsx";
import { clock, Field, Form, go, Icon, IconButton, oops, toast, WhoCanJoin } from "./ui.tsx";

const { room, members, chat, send, can } = st;

const embedded = (m?: Media | null) => m?.kind === "youtube" || m?.kind === "vimeo";
const openTab = signal<"queue" | "chat" | "people" | "room">("queue");

export function RoomPage(p: { id: string }) {
	const tab = openTab.value;
	const setTab = (t: typeof tab) => (openTab.value = t);
	const read = useSignal(0);
	const invite = useRef<string | undefined>(undefined);
	useEffect(() => {
		const come = () => {
			// The code sits behind the #, so it never reaches a server log or a link preview.
			invite.current = location.hash.match(/^#i=([\w-]+)$/)?.[1];
			// It is used up now. Whoever copies the address should not pass on a dead invite.
			if (invite.current) history.replaceState(null, "", location.pathname);
			st.enter(p.id, undefined, invite.current);
		};
		come();
		// Somebody who waits may get an invite and open it in the same tab.
		const late = () => location.hash.startsWith("#i=") && !room.value && come();
		addEventListener("hashchange", late);
		const seen = () => send({ t: "status", status: document.hidden ? "away" : "ok" });
		document.addEventListener("visibilitychange", seen);
		return () => {
			document.removeEventListener("visibilitychange", seen);
			removeEventListener("hashchange", late);
			hangUp();
			st.leave();
		};
	}, [p.id]);

	const r = room.value;
	const title = r?.title;
	useEffect(() => {
		document.title = title ? `${title} · equzex` : "equzex watch";
		return () => {
			document.title = "equzex watch";
		};
	}, [title]);

	const stop = st.closed.value;
	if (stop?.code === "password")
		return (
			<div class="page narrow panel">
				<h2>This room is locked</h2>
				<Form button="Enter" onSubmit={async f => st.enter(p.id, f.password, invite.current)}>
					<Field label="Password">
						<input name="password" type="password" autocomplete="off" required autofocus />
					</Field>
				</Form>
				{stop.message !== "This room needs a password." && <p class="bad">{stop.message}</p>}
			</div>
		);
	if (stop)
		return (
			<div class="center stack">
				<p>{stop.message}</p>
				<button onClick={() => go("/")}>Back to home</button>
			</div>
		);
	if (!r && st.waiting.value)
		return (
			<div class="center stack" role="status">
				<h2>
					<Icon name="lock" /> This room is private
				</h2>
				<p>You asked to come in as “{me.value?.name}”. Somebody in the room has to let you in.</p>
				<p class="dim">Keep this page open. If nobody answers, ask them for an invite link.</p>
				<button onClick={() => go("/")}>Back to home</button>
			</div>
		);
	if (!r) return <p class="center dim">Joining the room…</p>;

	const lines = chat.value.filter(c => c.uid && c.uid !== st.uid.value).length;
	if (tab === "chat") read.value = lines;
	const TABS = [
		["queue", `Queue${r.queue.length ? ` ${r.queue.length}` : ""}`],
		["chat", "Chat"],
		["people", `People ${members.value.length}`],
		["room", "Settings"],
	] as const;

	return (
		<div class={theater.value ? "room theater" : "room"}>
			<div class="stagecol">
				<div class="row roomhead">
					<h1 class="clip grow">
						{r.title} {r.visibility === "private" && <Icon name="lock" />}
					</h1>
					{!st.online.value && <span class="pill bad">Reconnecting…</span>}
					<SaveButton />
					<button class="row" onClick={() => shareRoom().catch(oops)}>
						<Icon name="link" /> Invite
					</button>
				</div>
				{r.about && <p class="dim two about">{r.about}</p>}
				<Knocks />
				<Stage />
				<div class="row wrap under">
					<div class="row">
						{REACTIONS.map(e => (
							<button key={e} class="emoji" aria-label={`React ${e}`} disabled={!can("chat")} onClick={() => send({ t: "react", emoji: e })}>
								{e}
							</button>
						))}
					</div>
					{can("playback") && (
						<button disabled={!r.current || !!r.ready} onClick={() => send({ t: "ready", act: "ask" })}>
							Ready check
						</button>
					)}
					<span class="grow" />
					<CallBar />
				</div>
				<CallTiles over={() => <OverChat button />} />
			</div>
			<aside class="side">
				<div class="tabs" role="tablist">
					{TABS.map(([id, label]) => (
						<button key={id} role="tab" aria-selected={tab === id} class={tab === id ? "on" : ""} onClick={() => setTab(id)}>
							{label}
							{id === "chat" && tab !== "chat" && lines > read.value && <i class="dot" />}
						</button>
					))}
				</div>
				{tab === "queue" && <Queue />}
				{tab === "chat" && <Chat />}
				{tab === "people" && <People />}
				{tab === "room" && <Settings />}
			</aside>
		</div>
	);
}

/** Private rooms get a fresh link for each person, other rooms have one link for all. */
async function shareRoom() {
	const r = room.value!;
	const once = r.visibility === "private" && can("kick");
	const url = `${location.origin}/r/${r.id}${once ? `#i=${await st.newInvite()}` : ""}`;
	if (navigator.share && matchMedia("(pointer: coarse)").matches) return navigator.share({ url }).catch(() => {});
	await navigator.clipboard.writeText(url).then(
		() => toast(once ? "Invite copied. It lets one person in and works for 7 days." : "Link copied."),
		() => prompt(once ? "Invite for one person" : "Room link", url),
	);
}

/** The owner keeps the room, everyone else puts it on their own list. */
function SaveButton() {
	const r = room.value!;
	const owner = st.self.value?.role === 4;
	if (owner === r.permanent) return null;
	const on = st.saved.value;
	return (
		<button
			class="row"
			aria-pressed={on}
			title={on ? "Take this room off your list" : "Only you can see your saved rooms"}
			onClick={() =>
				(on ? api.unsaveRoom(r.id) : api.saveRoom(r.id)).then(() => {
					if (!owner) st.saved.value = !on;
					toast(on ? "Removed from your list." : "Saved. You find it on the home page, only you can see it there.");
				}, oops)
			}
		>
			<Icon name="save" /> {on ? "Saved" : "Save"}
		</button>
	);
}

/** People in front of a private room. */
function Knocks() {
	const list = st.door.value?.waiting ?? [];
	if (!list.length || !can("kick")) return null;
	return (
		<div class="knocks" role="alert">
			{list.map(k => (
				<div key={k.uid} class="row">
					<span class="grow">
						<b>{k.name}</b> wants to come in <small class="dim">{k.account ? "has an account" : "guest, anyone can pick this name"}</small>
					</span>
					<button onClick={() => send({ t: "letIn", uid: k.uid, ok: false })}>No</button>
					<button class="primary" onClick={() => send({ t: "letIn", uid: k.uid, ok: true })}>
						Let in
					</button>
				</div>
			))}
		</div>
	);
}

// ---- player ----

/** Asks everyone whether they are ready, then counts down. */
function ReadyCheck() {
	const r = room.value!.ready!;
	const [now, setNow] = useState(st.serverNow);
	useEffect(() => {
		const t = setInterval(() => setNow(st.serverNow()), 100);
		return () => clearInterval(t);
	}, []);
	const cancel = can("playback") && <button class="calm" onClick={() => send({ t: "ready", act: "cancel" })}>Cancel</button>;
	if (r.at)
		return (
			<div class="empty">
				<p class="count" role="status">{Math.min(3, Math.max(1, Math.ceil((r.at - now) / 1000)))}</p>
				{cancel}
			</div>
		);
	const people = [...new Map(members.value.map(m => [m.uid, m.name]))];
	const mine = r.uids.includes(st.uid.value);
	return (
		<div class="empty">
			<h2>Is everyone ready?</h2>
			<p>
				{r.uids.length} of {people.length} ready
			</p>
			<p class="ready">
				{people.map(([uid, name]) => (
					<span key={uid} class={r.uids.includes(uid) ? "yes" : ""}>
						{r.uids.includes(uid) ? "✓" : "…"} {name}
					</span>
				))}
			</p>
			<div class="row wrap">
				<button class={mine ? "calm" : ""} onClick={() => send({ t: "ready", act: mine ? "no" : "yes" })}>
					{mine ? "Not yet" : "I'm ready"}
				</button>
				{can("playback") && <button class="calm" onClick={() => send({ t: "ready", act: "go" })}>Start now</button>}
				{cancel}
			</div>
		</div>
	);
}

function Stage() {
	const box = useRef<HTMLDivElement>(null);
	const frame = useRef<HTMLDivElement>(null);
	const player = useRef<Player | null>(null);
	const pos = useSignal(0);
	const drag = useSignal<number | null>(null);
	const dur = useSignal(0);
	const blocked = useSignal(false);
	const problem = useSignal("");
	const volume = useSignal(Number(localStorage.getItem("watch.volume") ?? 0.8));
	const lastVolume = useRef(0.8);
	const sounds = useSignal<{ names: string[]; now: number; choose: (i: number) => void } | null>(null);
	/** 1, or less while someone talks. */
	const share = useRef(1);
	const skips = useRef<[number, number][]>([]);
	const r = room.value!;
	const cur = r.current;
	const title = r.title;
	const withCaptions = cur?.kind === "youtube" && captions.value;

	const setVolume = (v: number) => {
		if (v > 0) lastVolume.current = v;
		volume.value = v;
		localStorage.setItem("watch.volume", String(v));
		player.current?.volume(v * share.current);
	};
	useSignalEffect(() => {
		const goal = talking.value && duck.value ? 0.25 : 1;
		if (goal === share.current) return;
		// In small steps, so that it fades instead of jumping. Back up more slowly than down.
		const t = setInterval(() => {
			const d = goal - share.current;
			share.current = Math.abs(d) < 0.08 ? goal : share.current + Math.sign(d) * (d < 0 ? 0.15 : 0.075);
			player.current?.volume(volume.peek() * share.current);
			if (share.current === goal) clearInterval(t);
		}, 60);
		return () => clearInterval(t);
	});
	const listenTo = (i: number) => {
		const s = sounds.value;
		if (!s) return;
		s.choose(i);
		sounds.value = { ...s, now: i };
	};

	// One player per queue entry.
	useEffect(() => {
		pos.value = 0;
		dur.value = cur?.duration ?? 0;
		blocked.value = false;
		problem.value = "";
		sounds.value = null;
		if (!cur) return;
		let gone = false;
		let p: Player | null = null;
		let lastSeek = 0;
		let pause = 0;
		let playAt = 0;
		let lastSkip = 0;
		let speed = 1;

		const tick = () => {
			const s = room.value;
			if (!p || !s || s.current?.id !== cur.id) return;
			const now = Date.now();
			const want = positionAt(s.play, st.serverNow());
			const total = p.duration();
			const live = total === Number.POSITIVE_INFINITY;
			if (total > 0 && !live && !s.current.duration) send({ t: "duration", id: cur.id, seconds: total });
			dur.value = live ? Number.POSITIVE_INFINITY : s.current.duration || total;
			pos.value = live ? p.time() : Math.min(want, dur.value || want);
			if (blocked.value) return;

			const over = total > 0 && want >= total - 0.3;
			if (s.play.playing && !over && p.paused()) p.play();
			if (!s.play.playing && !p.paused()) p.pause();

			const drift = p.time() - want;
			if (!live && !over && total > 0) {
				// Embedded players answer slowly, so they get more room and more time between jumps.
				const limit = !s.play.playing ? 0.3 : p.smooth ? 1 : 1.5;
				const least = p.smooth ? 1200 : 3000;
				// Someone moved the video, or we are in step: the next jump may come at once.
				if (s.play.at !== playAt || Math.abs(drift) <= limit) pause = 0;
				playAt = s.play.at;
				if (Math.abs(drift) > limit && now - lastSeek > pause) {
					lastSeek = now;
					// On a slow connection every jump starts loading again, so wait longer each time.
					pause = Math.min(Math.max(least, pause * 2), 24_000);
					p.seek(want);
				}
			}
			let rate = s.play.rate;
			if (p.smooth && !live && s.play.playing && Math.abs(drift) > 0.12) rate *= drift > 0 ? 0.95 : 1.05;
			if (rate !== speed) {
				speed = rate;
				p.rate(rate);
			}

			if (s.autoSkip && s.play.playing && st.isLeader() && now - lastSkip > 3000) {
				const hit = skips.current.find(([a, b]) => want >= a && want < b - 1);
				if (hit) {
					lastSkip = now;
					send({ t: "seek", pos: hit[1] });
					toast("Part skipped.");
				}
			}
		};
		const timer = setInterval(tick, 400);
		const unsub = room.subscribe(tick);

		createPlayer(frame.current!, cur, {
			ended: () => send({ t: "ended", id: cur.id }),
			buffering: on => send({ t: "status", status: on ? "buffering" : document.hidden ? "away" : "ok" }),
			error: m => (problem.value = m),
			blocked: () => (blocked.value = true),
			sounds: (names, now, choose) => {
				if (gone || names.length < 2) return;
				sounds.value = { names, now, choose };
				// The language picked last time, when this video has it too.
				const i = names.indexOf(localStorage.getItem("watch.sound") ?? "");
				if (i >= 0 && i !== now) listenTo(i);
			},
		}, withCaptions).then(
			made => {
				if (gone) return made.destroy();
				p = player.current = made;
				made.volume(volume.value * share.current);
				made.boost?.(boost.value);
				made.subtitles?.(room.value?.current?.subs);
				tick();
			},
			e => !gone && (problem.value = e.message),
		);
		return () => {
			gone = true;
			clearInterval(timer);
			unsub();
			p?.destroy();
			player.current = null;
			frame.current?.replaceChildren();
		};
	}, [cur?.id, withCaptions]);
	useSignalEffect(() => {
		// Read first: without a player yet the line below would never look at it, and never run again.
		const x = boost.value;
		player.current?.boost?.(x);
	});

	const kinds = String(r.skipKinds ?? DEFAULT_SKIP);
	useEffect(() => {
		let gone = false;
		skips.current = [];
		if (cur?.kind === "youtube" && r.autoSkip && kinds) api.segments(cur.ref, kinds.split(",")).then(s => !gone && (skips.current = s), () => {});
		return () => void (gone = true);
	}, [cur?.id, r.autoSkip, kinds]);

	// The buttons of the small window, of headphones and of the keyboard.
	useEffect(() => {
		const s = navigator.mediaSession;
		if (!s || !cur) return;
		s.metadata = new MediaMetadata({ title: cur.title, artist: title, artwork: cur.thumb ? [{ src: cur.thumb }] : [] });
		s.setActionHandler("play", () => can("playback") && send({ t: "play" }));
		s.setActionHandler("pause", () => can("playback") && send({ t: "pause" }));
		s.setActionHandler("nexttrack", () => can("skip") && send({ t: "skip" }));
		return () => {
			s.metadata = null;
			for (const a of ["play", "pause", "nexttrack"] as const) s.setActionHandler(a, null);
		};
	}, [cur?.id, title]);

	useEffect(() => player.current?.subtitles?.(cur?.subs), [cur?.subs]);

	const mayPlay = can("playback") && !!cur;
	const toggle = () => mayPlay && send({ t: room.value!.play.playing || room.value!.play.wait ? "pause" : "play" });
	const jump = (by: number) => mayPlay && send({ t: "seek", pos: positionAt(room.value!.play, st.serverNow()) + by });
	/** iPhones cannot do full screen with more than the bare video. There the player covers the page instead. */
	const cover = useSignal(false);
	const full = cover.value || (!!box.current && filling.value === box.current);
	const chatting = useSignal(false);
	useEffect(() => {
		if (!full) chatting.value = false;
	}, [full]);
	/** YouTube and Vimeo want nothing on top of their small player, so there the last message appears next to the title. */
	const layer = full || !embedded(cur);
	const writeMessage = () => {
		if (layer) chatting.value = true;
		else openTab.value = "chat";
		// The field appears with the next update.
		setTimeout(() => (layer ? box.current : document.querySelector(".side"))?.querySelector<HTMLInputElement>("input[name=text]")?.focus(), 60);
	};
	const fullscreen = () => {
		if (document.fullscreenElement) document.exitFullscreen();
		else if (!box.current?.requestFullscreen) cover.value = !cover.value;
		else
			box.current
				.requestFullscreen()
				// Phones turn to landscape by themselves. Computers refuse, which is fine.
				.then(() => (screen.orientation as any)?.lock?.("landscape"))
				.catch(() => {});
	};

	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("input, textarea, select, button, a, summary")) return;
			const act: Record<string, () => void> = {
				" ": toggle, k: toggle, f: fullscreen,
				ArrowLeft: () => jump(-5), ArrowRight: () => jump(5), j: () => jump(-10), l: () => jump(10),
				Home: () => mayPlay && send({ t: "seek", pos: 0 }),
				End: () => mayPlay && Number.isFinite(dur.value) && dur.value > 5 && send({ t: "seek", pos: dur.value - 3 }),
				t: writeMessage,
				m: () => setVolume(volume.value ? 0 : lastVolume.current),
				ArrowUp: () => setVolume(Math.min(1, volume.value + 0.05)),
				ArrowDown: () => setVolume(Math.max(0, volume.value - 0.05)),
			};
			if (!act[e.key]) return;
			e.preventDefault();
			act[e.key]();
		};
		addEventListener("keydown", key);
		return () => removeEventListener("keydown", key);
	});

	const live = dur.value === Number.POSITIVE_INFINITY;
	const shown = drag.value ?? pos.value;
	const voted = r.skipVotes.includes(st.uid.value);
	const waiting = members.value.filter(m => m.status === "buffering" && m.cid !== st.cid.value);

	return (
		<div class={`stage${full ? " full" : ""}${cover.value ? " cover" : ""}`} ref={box}>
			<div class="frame">
				<div class="mount" ref={frame} />
				{!cur && (
					<div class="empty">
						<img src="/icon.svg" alt="" />
						<p>Nothing is playing. Add a video from the queue.</p>
					</div>
				)}
				{problem.value && (
					<div class="empty">
						<p>{problem.value}</p>
						<button onClick={() => send({ t: can("skip") ? "skip" : "voteSkip" })}>{can("skip") ? "Skip it" : "Vote to skip"}</button>
					</div>
				)}
				{r.play.wait && !problem.value && <p class="notice">This video is still being converted. It continues by itself in a moment.</p>}
				{r.ready && !problem.value && <ReadyCheck />}
				{blocked.value && !r.ready && !problem.value && (
					<div class="empty">
						<button
							class="primary big"
							onClick={() => {
								blocked.value = false;
								player.current?.play();
							}}
						>
							Tap to watch with everyone
						</button>
					</div>
				)}
				{layer && (
					<div class={`over${chatting.value ? " chatting" : ""}`}>
						{full && <MiniTiles />}
						<OverChat open={chatting.value} onClose={() => (chatting.value = false)} />
					</div>
				)}
			</div>
			<div class="floats" aria-hidden="true">
				{st.floats.value.map(f => (
					<span key={f.id} style={{ left: `${f.x}%` }}>
						{f.emoji}
						<small>{f.name}</small>
					</span>
				))}
			</div>
			<div class="controls">
				<input
					class="seek"
					type="range"
					aria-label="Position"
					min={0}
					max={live ? 1 : dur.value || 1}
					step={0.1}
					value={live ? 1 : shown}
					style={{ "--p": `${live ? 100 : (shown / (dur.value || 1)) * 100}%` }}
					disabled={!mayPlay || live || !dur.value}
					onInput={e => (drag.value = Number(e.currentTarget.value))}
					onChange={e => {
						send({ t: "seek", pos: Number(e.currentTarget.value) });
						pos.value = Number(e.currentTarget.value);
						drag.value = null;
					}}
				/>
				<div class="row">
					<IconButton icon={r.play.playing || r.play.wait ? "pause" : "play"} label={r.play.playing || r.play.wait ? "Pause" : "Play"} disabled={!mayPlay} onClick={toggle} />
					<IconButton icon="replay" label="Back 10 seconds" disabled={!mayPlay || live} onClick={() => jump(-10)} />
					<IconButton icon="forward" label="Forward 10 seconds" disabled={!mayPlay || live} onClick={() => jump(10)} />
					{can("skip") ? (
						<IconButton icon="next" label="Next video" disabled={!cur} onClick={() => send({ t: "skip" })} />
					) : (
						<button class={voted ? "on row" : "row"} disabled={!cur} onClick={() => send({ t: "voteSkip" })}>
							<Icon name="next" /> Skip {r.skipVotes.length}/{r.skipNeeded}
						</button>
					)}
					<span class="time">{live ? "Live" : `${clock(shown)} / ${clock(dur.value)}`}</span>
					{layer || !chatOver.value ? null : <LastMessage />}
					<span class="grow clip dim now">{waiting.length ? `Waiting for ${waiting.map(m => m.name).join(", ")}` : cur?.title}</span>
					{sounds.value && (
						<select
							class="lang"
							aria-label="Audio language"
							title="Audio language, only for you"
							value={sounds.value.now}
							onChange={e => {
								const i = Number(e.currentTarget.value);
								localStorage.setItem("watch.sound", sounds.value!.names[i]);
								listenTo(i);
							}}
						>
							{sounds.value.names.map((n, i) => (
								<option key={n} value={i}>
									{n}
								</option>
							))}
						</select>
					)}
					<select
						aria-label="Speed"
						value={r.play.rate}
						disabled={!mayPlay || live}
						onChange={e => send({ t: "rate", rate: Number(e.currentTarget.value) })}
					>
						{[0.5, 0.75, 1, 1.25, 1.5, 2].map(x => (
							<option key={x} value={x}>
								{x}×
							</option>
						))}
					</select>
					<IconButton
						icon={volume.value ? "volume" : "muted"}
						label={volume.value ? "Mute" : "Unmute"}
						onClick={() => setVolume(volume.value ? 0 : lastVolume.current)}
					/>
					<input
						class="vol"
						type="range"
						aria-label="Volume"
						min={0}
						max={1}
						step={0.01}
						value={volume.value}
						style={{ "--p": `${volume.value * 100}%` }}
						onInput={e => setVolume(Number(e.currentTarget.value))}
					/>
					{cur && !["youtube", "vimeo"].includes(cur.kind) && document.pictureInPictureEnabled && (
						<IconButton
							icon="pip"
							label="Picture in picture"
							onClick={() =>
								(document.pictureInPictureElement
									? document.exitPictureInPicture()
									: player.current?.video?.requestPictureInPicture()
								)?.catch(() => {})
							}
						/>
					)}
					<IconButton
						icon="chat"
						label="Chat"
						on={layer && chatting.value}
						onClick={() => (layer && chatting.value ? (chatting.value = false) : writeMessage())}
					/>
					{!full && (
						<span class="wide-only">
							<IconButton icon="theater" label="Theater view" on={theater.value} onClick={() => (theater.value = !theater.value)} />
						</span>
					)}
					<IconButton icon="full" label="Full screen" onClick={fullscreen} />
				</div>
			</div>
		</div>
	);
}

// ---- queue ----

function Queue() {
	const r = room.value!;
	const [text, setText] = useState("");
	const [found, setFound] = useState<Media[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [more, setMore] = useState("");
	const mayAdd = can("add");

	const add = (items: Media[], next = false) => send({ t: "add", items, next });
	const submit = async (e: Event) => {
		e.preventDefault();
		const q = text.trim();
		if (!q || busy) return;
		setBusy(true);
		try {
			if (/^https?:\/\//i.test(q)) {
				const items = await api.resolve(q);
				if (items.length === 1) {
					add(items);
					setText("");
					setFound(null);
				} else setFound(items);
			} else setFound(await api.search(q));
		} catch (err) {
			oops(err);
		}
		setBusy(false);
	};
	/** For the current video, or for one in the queue. */
	const subtitles = (id?: string) =>
		pickFile(".srt,.vtt,.ass,.ssa", async file => {
			try {
				if (file.size > 900_000) throw new Error("That subtitle file is too large.");
				const { url } = await api.subtitles(await file.text());
				send(id ? { t: "edit", id, subs: url } : { t: "subs", url });
			} catch (e) {
				oops(e);
			}
		});
	const native = r.current && !embedded(r.current);

	return (
		<div class="tab">
			{mayAdd && (
				<>
					<form class="row" onSubmit={submit}>
						<input
							class="grow"
							value={text}
							onInput={e => setText(e.currentTarget.value)}
							placeholder={info.value?.search ? "Paste a link or search YouTube" : "Paste a video link"}
							aria-label="Video link or search"
						/>
						<button class="primary" disabled={busy}>
							{busy ? "…" : "Add"}
						</button>
					</form>
					<div class="row wrap">
						<button class="row" disabled={running()} onClick={pickUpload}>
							<Icon name="upload" /> {running() ? `${job.value!.converting ? "Converting" : "Uploading"} ${Math.floor(job.value!.done * 100)}%` : "Upload"}
						</button>
						{me.value?.account && (
							<button
								onClick={() =>
									api.uploads().then(l => {
										if (!l.length) toast("You have no uploaded videos yet.");
										else setFound(l.map(u => ({ kind: "file", ref: u.url, title: u.name, thumb: u.thumb })));
									}, oops)
								}
							>
								My videos
							</button>
						)}
						{native && (
							<button class="row" onClick={() => (r.current?.subs ? send({ t: "subs", url: "" }) : subtitles())}>
								<Icon name="cc" /> {r.current?.subs ? "Remove subtitles" : "Subtitles"}
							</button>
						)}
					</div>
				</>
			)}
			{found && (
				<div class="found">
					<div class="row">
						<b class="grow">{found.length ? `${found.length} found` : "Nothing found"}</b>
						{found.length > 1 && (
							<button
								onClick={() => {
									add(found);
									setFound(null);
								}}
							>
								Add all
							</button>
						)}
						<IconButton icon="close" label="Close results" onClick={() => setFound(null)} />
					</div>
					<ul class="list">
						{found.map(m => (
							<li key={m.ref} class="item">
								<Thumb m={m} />
								<span class="grow two">{m.title}</span>
								<IconButton icon="top" label="Play next" onClick={() => add([m], true)} />
								<IconButton icon="plus" label="Add to queue" onClick={() => add([m])} />
							</li>
						))}
					</ul>
				</div>
			)}
			{r.queue.length > 0 && (
				<div class="row">
					<small class="grow">
						{{ queue: "In order", vote: "Most votes plays next", loop: "Loops forever", repeat: "Repeating the current video", dj: "DJ: repeats until you pick another one" }[r.mode]}
					</small>
					<IconButton icon="shuffle" label="Shuffle" disabled={!can("order")} onClick={() => send({ t: "shuffle" })} />
					<button class="quiet" disabled={!can("remove")} onClick={() => confirm("Remove everything from the queue?") && send({ t: "clear" })}>
						Clear
					</button>
				</div>
			)}
			<ul class="list">
				{(r.mode === "vote" ? r.queue.toSorted((a, b) => b.votes.length - a.votes.length) : r.queue).map((q, i) => (
					<li key={q.id}>
						<div class="item">
						<button class="plain" title="Play now" aria-label={`Play ${q.title} now`} disabled={!can("skip")} onClick={() => send({ t: "playNow", id: q.id })}>
							<Thumb m={q} />
						</button>
						<span class="grow">
							<span class="two">{q.title}</span>
							<small>
								Added by {q.by}
								{q.start ? ` · starts at ${clock(q.start)}` : ""}
								{q.subs ? " · subtitles" : ""}
							</small>
						</span>
						{r.mode === "vote" ? (
							<button class={q.votes.includes(st.uid.value) ? "on row" : "row"} aria-label="Vote" onClick={() => send({ t: "vote", id: q.id })}>
								<Icon name="up" /> {q.votes.length}
							</button>
						) : (
							can("order") && i > 0 && (
								<IconButton icon="top" label="Play next" onClick={() => send({ t: "move", id: q.id, to: 0 })} />
							)
						)}
						<IconButton icon="more" label={`More for ${q.title}`} on={more === q.id} onClick={() => setMore(more === q.id ? "" : q.id)} />
						{can("remove") && <IconButton icon="close" label="Remove" onClick={() => send({ t: "remove", id: q.id })} />}
						</div>
						{more === q.id && <More q={q} i={i} last={r.queue.length - 1} subtitles={() => subtitles(q.id)} />}
					</li>
				))}
			</ul>
			{!r.queue.length && !found && <p class="dim">The queue is empty. YouTube, Google Drive, Dropbox, Archive.org and direct video links work.</p>}
		</div>
	);
}

/** Everything else that can be done with one entry of the queue. */
function More({ q, i, last, subtitles }: { q: QueueItem; i: number; last: number; subtitles: () => void }) {
	const to = (n: number) => send({ t: "move", id: q.id, to: n });
	const link = q.kind === "youtube" ? `https://youtu.be/${q.ref}` : q.kind === "vimeo" ? `https://vimeo.com/${q.ref}` : q.ref;
	return (
		<div class="row wrap more">
			{can("skip") && <button onClick={() => send({ t: "playNow", id: q.id })}>Play now</button>}
			{can("order") && room.value!.mode !== "vote" && (
				<>
					{i > 0 && <button onClick={() => to(i - 1)}>Move up</button>}
					{i < last && <button onClick={() => to(i + 1)}>Move down</button>}
					{i < last && <button onClick={() => to(last)}>Play last</button>}
				</>
			)}
			{can("add") && (
				<button
					onClick={() => {
						const t = prompt("Start at which time? For example 1:30. Leave empty for the beginning.", q.start ? clock(q.start) : "");
						if (t === null) return;
						if (!/^\s*(\d{1,5}(:[0-5]?\d){0,2})?\s*$/.test(t)) return toast("Write a time such as 1:30.", true);
						send({ t: "edit", id: q.id, start: t.trim().split(":").reduce((a, x) => a * 60 + Number(x), 0) });
					}}
				>
					Start at…
				</button>
			)}
			{can("add") && !embedded(q) && (
				<button onClick={() => (q.subs ? send({ t: "edit", id: q.id, subs: "" }) : subtitles())}>{q.subs ? "Remove subtitles" : "Add subtitles"}</button>
			)}
			<button onClick={() => copy(link)}>Copy link</button>
		</div>
	);
}

const Thumb = ({ m }: { m: Media }) => (
	<span class="thumb">
		{m.thumb && <img src={m.thumb} alt="" loading="lazy" />}
		{m.duration && <i>{clock(m.duration)}</i>}
	</span>
);

// ---- chat ----

/** Chat over the full screen: new messages float for a moment, and the whole chat opens on request. */
function OverChat(p: { open?: boolean; button?: boolean; onClose?: () => void }) {
	const own = useSignal(false);
	const open = p.open || own.value;
	const fresh = useFresh();
	return (
		<>
			{p.button && (
				<span class="overbtn">
					<IconButton icon="chat" label="Chat" on={open} onClick={() => (own.value = !open)} />
				</span>
			)}
			{open ? (
				<div class="overchat" onDblClick={e => e.stopPropagation()}>
					<Chat onEscape={p.onClose} />
				</div>
			) : (
				<div class="fresh" aria-hidden="true">
					{fresh.map(c => (
						<p key={c.id}>
							<b>{c.name}</b> {c.text}
						</p>
					))}
				</div>
			)}
		</>
	);
}
/** How long a new message floats, in milliseconds. */
const SHOWN = 8000;

/** The messages of the last seconds. */
function useFresh(): ChatLine[] {
	const now = useSignal(st.serverNow());
	useEffect(() => {
		now.value = st.serverNow();
		const t = setInterval(() => (now.value = st.serverNow()), 1000);
		return () => clearInterval(t);
	}, [chat.value]);
	return chatOver.value ? chat.value.filter(c => c.uid && now.value - c.at < SHOWN).slice(-4) : [];
}

function LastMessage() {
	const c = useFresh().at(-1);
	if (!c) return null;
	return (
		<span key={c.id} class="clip lastmsg" aria-hidden="true">
			<b>{c.name}</b> {c.text}
		</span>
	);
}

/** A link in the chat can go straight into the queue. */
const addLink = (url: string) =>
	api.resolve(url).then(items => {
		send({ t: "add", items });
	}, oops);

function Chat({ onEscape }: { onEscape?: () => void }) {
	const end = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const stick = useRef(true);
	const lines = chat.value;
	const [answer, setAnswer] = useState<ChatLine | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const told = useRef(0);
	const typists = Object.values(st.typing.value);
	useEffect(() => {
		if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight;
	}, [lines]);
	return (
		<div class="tab chat">
			<div
				class="lines"
				ref={list}
				onScroll={e => {
					const l = e.currentTarget;
					stick.current = l.scrollHeight - l.scrollTop - l.clientHeight < 60;
				}}
			>
				{lines.map(c =>
					c.uid ? (
						<div key={c.id} class={`line${c.uid === st.uid.value ? " mine" : ""}`}>
							<div class="grow">
								{c.reply && (
									<small class="quote">
										<b>{c.reply.name}</b> {c.reply.text}
									</small>
								)}
								<b>{c.name}</b> <Rich text={c.text} />{" "}
								<time title={new Date(c.at).toLocaleString()}>{new Date(c.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
							</div>
							{can("chat") && (
								<IconButton
									icon="reply"
									label={`Reply to ${c.name}`}
									onClick={() => {
										setAnswer(c);
										input.current?.focus();
									}}
								/>
							)}
						</div>
					) : (
						<p key={c.id} class="note">
							{c.text}
						</p>
					),
				)}
				<div ref={end} />
			</div>
			<small class="typing" role="status">
				{typists.length > 0 && (typists.length > 2 ? "Several people are typing…" : `${typists.join(" and ")} ${typists.length > 1 ? "are" : "is"} typing…`)}
			</small>
			{answer && can("chat") && (
				<div class="row">
					<small class="quote grow clip">
						Reply to <b>{answer.name}</b> {answer.text}
					</small>
					<IconButton icon="close" label="Cancel reply" onClick={() => setAnswer(null)} />
				</div>
			)}
			{can("chat") ? (
				<form
					class="row"
					onSubmit={e => {
						e.preventDefault();
						const i = e.currentTarget.elements.namedItem("text") as HTMLInputElement;
						if (!i.value.trim() || !st.online.value) return;
						stick.current = true;
						send({ t: "chat", text: i.value, reply: answer?.id });
						i.value = "";
						told.current = 0;
						setAnswer(null);
					}}
				>
					<input
						ref={input}
						name="text"
						class="grow"
						maxLength={500}
						autocomplete="off"
						placeholder="Message"
						aria-label="Message"
						onInput={e => {
							if (!e.currentTarget.value || Date.now() - told.current < 2500) return;
							told.current = Date.now();
							send({ t: "typing" });
						}}
						onKeyDown={e => {
							if (e.key !== "Escape") return;
							setAnswer(null);
							onEscape?.();
						}}
					/>
					<button class="ib on" aria-label="Send">
						<Icon name="send" />
					</button>
				</form>
			) : (
				<p class="dim">Chat is limited in this room.</p>
			)}
		</div>
	);
}

/** Makes links clickable, and times like 1:23 jump the video. */
function Rich({ text }: { text: string }) {
	return (
		<>
			{text.split(/(https?:\/\/\S+|\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b)/).map((s, i) => {
				if (i % 2 === 0) return s;
				if (s.startsWith("http"))
					return (
						<span key={i}>
							<a href={s} target="_blank" rel="noreferrer noopener">
								{s}
							</a>
							{can("add") && (
								<button class="plain link addlink" onClick={() => addLink(s)}>
									Add to queue
								</button>
							)}
						</span>
					);
				const sec = s.split(":").reduce((a, x) => a * 60 + Number(x), 0);
				return (
					<button key={i} class="plain link" disabled={!can("playback")} onClick={() => send({ t: "seek", pos: sec })}>
						{s}
					</button>
				);
			})}
		</>
	);
}

// ---- people ----

function People() {
	const mine = st.self.value?.role ?? 0;
	return (
		<ul class="tab list">
			{members.value.map(m => (
				<li key={m.cid} class="row person">
					<i class={`dot ${m.status}`} title={{ ok: "Watching", buffering: "Buffering", away: "Away" }[m.status]} />
					<span class="grow clip">
						{m.name} {m.cid === st.cid.value && <small>(you)</small>}
					</span>
					{m.cid === st.cid.value && (
						<IconButton
							icon="edit"
							label="Change your name"
							onClick={() => {
								const n = prompt("Your name", m.name)?.trim();
								if (n && n !== m.name) api.rename(n).catch(oops);
							}}
						/>
					)}
					{m.call && <Icon name="phone" />}
					{can("settings") && m.role < mine ? (
						<select aria-label={`Role of ${m.name}`} value={m.role} onChange={e => send({ t: "role", uid: m.uid, role: Number(e.currentTarget.value) as Role })}>
							{ROLE_NAMES.map((n, i) => (i < mine && (i > 1 || i === m.role || (i < m.role && i === 0)) ? <option key={n} value={i}>{i === 0 && m.role > 1 ? "No special role" : n}</option> : null))}
						</select>
					) : (
						m.role > 1 && <small>{ROLE_NAMES[m.role]}</small>
					)}
					{can("kick") && m.role < mine && (
						<button class="quiet" onClick={() => confirm(`Remove ${m.name} for 10 minutes?`) && send({ t: "kick", cid: m.cid })}>
							Remove
						</button>
					)}
				</li>
			))}
		</ul>
	);
}

// ---- settings ----

const MODES: [QueueMode, string][] = [
	["queue", "In order"],
	["vote", "Vote for next"],
	["loop", "Loop the queue"],
	["repeat", "Repeat one"],
	["dj", "DJ: repeat until someone changes it"],
];
const SKIPS: [SkipKind, string][] = [
	["sponsor", "Paid sponsors"],
	["selfpromo", "Self-promotion"],
	["interaction", "“Like and subscribe”"],
	["intro", "Intros"],
	["outro", "Outros and credits"],
	["preview", "Previews and recaps"],
	["music_offtopic", "Talking in music videos"],
];
const ACTIONS: [Action, string][] = [
	["playback", "Play, pause and seek"],
	["skip", "Skip videos"],
	["add", "Add videos"],
	["remove", "Remove videos"],
	["order", "Reorder the queue"],
	["chat", "Chat and react"],
	["call", "Join the call"],
	["kick", "Remove people"],
	["settings", "Change settings and roles"],
];

function Allowed() {
	const d = st.door.value;
	if (!d) return null;
	return (
		<div class="stack">
			<h3>Allowed to come in</h3>
			{!d.allowed.length && <p class="dim">Nobody yet. Press Invite to make a link for one person.</p>}
			<ul class="list">
				{d.allowed.map(p => (
					<li key={p.uid} class="row person">
						<span class="grow clip">{p.name}</span>
						<button class="quiet" onClick={() => confirm(`Remove ${p.name}? They leave the room and have to ask again.`) && send({ t: "forget", uid: p.uid })}>
							Remove
						</button>
					</li>
				))}
			</ul>
			{d.invites > 0 && (
				<div class="row">
					<span class="grow">{d.invites === 1 ? "1 unused invite" : `${d.invites} unused invites`}</span>
					<button onClick={() => send({ t: "cancelInvites" })}>Cancel all</button>
				</div>
			)}
		</div>
	);
}

/** For the whole room, or only for this person. */
function Settings() {
	const [mine, setMine] = useState(false);
	return (
		<div class="tab stack">
			<div class="seg">
				<button class={mine ? "" : "on"} aria-pressed={!mine} onClick={() => setMine(false)}>
					This room
				</button>
				<button class={mine ? "on" : ""} aria-pressed={mine} onClick={() => setMine(true)}>
					Only for me
				</button>
			</div>
			{mine ? <MySettings /> : <RoomSettings />}
		</div>
	);
}

function RoomSettings() {
	const r = room.value!;
	const may = can("settings");
	const mine = st.self.value?.role ?? 0;
	const set = (patch: SettingsPatch) => send({ t: "settings", patch });
	return (
		<div class="stack">
			{!may && <p class="dim">Only moderators can change these settings.</p>}
			<Field label="Room name">
				<input key={r.title} defaultValue={r.title} maxLength={60} disabled={!may} onChange={e => set({ title: e.currentTarget.value })} />
			</Field>
			<Field label="About this room">
				<textarea
					key={r.about}
					defaultValue={r.about}
					maxLength={300}
					rows={2}
					disabled={!may}
					placeholder="For example: horror films, every Friday at 9"
					onChange={e => set({ about: e.currentTarget.value })}
				/>
			</Field>
			<WhoCanJoin value={r.visibility} disabled={!may} onChange={visibility => set({ visibility })} />
			{r.visibility === "private" && can("kick") && <Allowed />}
			<Field label="What plays next">
				<select value={r.mode} disabled={!may} onChange={e => set({ mode: e.currentTarget.value as QueueMode })}>
					{MODES.map(([v, l]) => (
						<option key={v} value={v}>
							{l}
						</option>
					))}
				</select>
			</Field>
			<label class="check">
				<input type="checkbox" checked={r.autoSkip} disabled={!may} onChange={e => set({ autoSkip: e.currentTarget.checked })} /> Skip parts of YouTube videos
			</label>
			{r.autoSkip && (
				<div class="skips">
					{SKIPS.map(([k, label]) => {
						const on = r.skipKinds ?? DEFAULT_SKIP;
						return (
							<label key={k} class="check">
								<input
									type="checkbox"
									checked={on.includes(k)}
									disabled={!may}
									onChange={e => set({ skipKinds: e.currentTarget.checked ? [...on, k] : on.filter(x => x !== k) })}
								/>{" "}
								{label}
							</label>
						);
					})}
				</div>
			)}
			{may && (
				<form
					class="row"
					onSubmit={e => {
						e.preventDefault();
						const i = e.currentTarget.elements.namedItem("pw") as HTMLInputElement;
						if (!i.value) return;
						set({ password: i.value });
						i.value = "";
						toast("Password saved.");
					}}
				>
					<input name="pw" type="password" class="grow" autocomplete="new-password" aria-label="Room password" placeholder={r.locked ? "New password" : "Add a password"} />
					<button>Set</button>
					{r.locked && (
						<button type="button" onClick={() => set({ password: "" })}>
							Remove
						</button>
					)}
				</form>
			)}
			<h3>Who can</h3>
			{ACTIONS.map(([a, label]) => (
				<label key={a} class="row">
					<span class="grow">{label}</span>
					<select value={r.perms[a]} disabled={!may || r.perms[a] > mine} onChange={e => set({ perms: { [a]: Number(e.currentTarget.value) } })}>
						{["Everyone", "Members", "Trusted", "Moderators", "Owner"].map((n, i) =>
							(i <= mine && (i > 1 || (a !== "kick" && a !== "settings"))) || i === r.perms[a] ? (
								<option key={n} value={i}>
									{n}
								</option>
							) : null,
						)}
					</select>
				</label>
			))}
		</div>
	);
}
