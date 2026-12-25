import type { Media } from "../../shared/protocol.ts";
import { api, info } from "./api.ts";
import { audio } from "./prefs.ts";

export interface PlayerEvents {
	ended(): void;
	buffering(on: boolean): void;
	error(message: string): void;
	/** The browser wants a click before it plays sound. */
	blocked(): void;
	/** The languages in the video. `choose` takes a place in the list. */
	sounds(names: string[], now: number, choose: (i: number) => void): void;
}

export interface Player {
	play(): void;
	pause(): void;
	paused(): boolean;
	seek(s: number): void;
	time(): number;
	/** 0 while unknown, Infinity for live streams. */
	duration(): number;
	rate(r: number): void;
	volume(v: number): void;
	destroy(): void;
	/** Small speed changes hide drift better than jumps. Only native video supports them well. */
	smooth: boolean;
	video?: HTMLVideoElement;
	subtitles?(url: string | undefined): void;
	/** Louder than the original, from 1 to 3. Missing where the browser does not let us at the sound. */
	boost?(x: number): void;
}

/** Google Drive refuses players on other websites, so our server passes those files on. */
async function playable(ref: string): Promise<string> {
	if (!ref.startsWith("https://drive.usercontent.google.com/")) return ref;
	const from = new URL(ref).searchParams;
	return (await api.drive(from.get("id"), from.get("resourcekey") ?? undefined)).url;
}

async function html5(el: HTMLElement, m: Media, ev: PlayerEvents): Promise<Player> {
	const v = document.createElement("video");
	// Our own videos may live on another domain, which allows this. Without it their sound cannot be made louder.
	const base = info.value?.uploadBase;
	const ours = m.ref.startsWith(`${location.origin}/`) || (!!base && m.ref.startsWith(`${base}/media/`));
	if (ours) v.crossOrigin = "anonymous";
	v.playsInline = true;
	v.preload = "auto";
	el.append(v);
	let gone = false;
	v.addEventListener("ended", () => ev.ended());
	v.addEventListener("waiting", () => ev.buffering(true));
	for (const e of ["playing", "canplay", "pause"]) v.addEventListener(e, () => ev.buffering(false));
	const failed = () => !gone && ev.error("This video could not be played. The link may be broken or blocked by its site.");
	v.addEventListener("error", failed);

	let closeStream = () => {};
	// Only Apple's own HLS player is good. Chrome has one too, but hls.js handles growing streams better.
	const hlsjs = m.kind === "hls" && !(/Apple/.test(navigator.vendor) && v.canPlayType("application/vnd.apple.mpegurl"));
	const { default: Hls } = hlsjs ? await import("hls.js") : { default: null };
	if (Hls?.isSupported()) {
		// Without a start position a video that is still being converted would start at its newest part.
		const hls = new Hls({ startPosition: m.duration ? 0 : -1 });
		hls.on(Hls.Events.ERROR, (_e, d) => {
			if (!d.fatal) return;
			if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
			else failed();
		});
		hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_e, d) =>
			// hls.js picks its own first track after this event.
			setTimeout(() => {
				if (gone) return;
				ev.sounds(d.audioTracks.map((t, i) => t.name || t.lang || `Audio ${i + 1}`), Math.max(0, hls.audioTrack), i => (hls.audioTrack = i));
			}),
		);
		hls.loadSource(m.ref);
		hls.attachMedia(v);
		closeStream = () => hls.destroy();
	} else if (m.kind === "dash") {
		const { MediaPlayer } = await import("dashjs");
		const dash = MediaPlayer().create();
		dash.initialize(v, m.ref, false);
		dash.on("error", failed);
		dash.on("streamInitialized", () => {
			const list = dash.getTracksFor("audio");
			ev.sounds(list.map((t, i) => t.labels?.[0]?.text || t.lang || `Audio ${i + 1}`), Math.max(0, list.indexOf(dash.getCurrentTrackFor("audio")!)), i => dash.setCurrentTrack(list[i]));
		});
		closeStream = () => dash.destroy();
	} else {
		// Only Safari has this list.
		const list = (v as any).audioTracks as (EventTarget & ArrayLike<{ label: string; language: string; enabled: boolean }>) | undefined;
		v.addEventListener("loadedmetadata", () => {
			const all = list ? Array.from(list) : [];
			ev.sounds(all.map((t, i) => t.label || t.language || `Audio ${i + 1}`), Math.max(0, all.findIndex(t => t.enabled)), i => all.forEach((t, x) => (t.enabled = x === i)));
		});
		try {
			v.src = await playable(m.ref);
		} catch {
			failed();
		}
	}

	let blob = "";
	let gain: GainNode | undefined;
	const reachable = () => v.currentSrc.startsWith("blob:") || v.currentSrc.startsWith(`${location.origin}/`) || (ours && m.kind === "file");
	return {
		boost(x) {
			// From then on all sound goes through here, so this only starts when somebody wants it.
			if (!gain) {
				if (x === 1 || !reachable()) return;
				const c = audio();
				gain = c.createGain();
				const limiter = c.createDynamicsCompressor();
				limiter.threshold.value = -3;
				limiter.knee.value = 0;
				limiter.ratio.value = 20;
				limiter.attack.value = 0.002;
				c.createMediaElementSource(v).connect(gain).connect(limiter).connect(c.destination);
			}
			gain.gain.value = x;
		},
		smooth: true,
		video: v,
		play() {
			v.play().catch((e: DOMException) => e.name === "NotAllowedError" && !gone && ev.blocked());
		},
		pause: () => v.pause(),
		paused: () => v.paused,
		seek: s => {
			v.currentTime = s;
		},
		time: () => v.currentTime,
		// While a video is being converted the player only knows the length of the finished part.
		duration: () => (m.kind === "hls" && m.duration) || v.duration || 0,
		rate: r => {
			if (v.playbackRate !== r) v.playbackRate = r;
		},
		volume: x => {
			v.volume = x;
			v.muted = x === 0;
		},
		async subtitles(url) {
			v.querySelector("track")?.remove();
			URL.revokeObjectURL(blob);
			if (!url) return;
			// Loaded by hand, because <track> refuses files from another domain.
			const r = await fetch(url).catch(() => null);
			if (!r?.ok || gone) return;
			blob = URL.createObjectURL(await r.blob());
			const t = document.createElement("track");
			t.kind = "subtitles";
			t.label = "Subtitles";
			t.src = blob;
			t.default = true;
			v.append(t);
			t.track.mode = "showing";
		},
		destroy() {
			gone = true;
			closeStream();
			URL.revokeObjectURL(blob);
			v.removeAttribute("src");
			v.load();
			v.remove();
		},
	};
}

let ytApi: Promise<any> | null = null;
function loadYouTube(): Promise<any> {
	ytApi ??= new Promise((resolve, reject) => {
		const w = window as any;
		w.onYouTubeIframeAPIReady = () => resolve(w.YT);
		const s = document.createElement("script");
		s.src = "https://www.youtube.com/iframe_api";
		s.onerror = () => {
			ytApi = null;
			reject(new Error("YouTube could not be loaded. An ad blocker may be blocking it."));
		};
		document.head.append(s);
	});
	return ytApi;
}

const YT_ERRORS: Record<number, string> = {
	100: "This video was removed or is private.",
	101: "The owner does not allow this video outside YouTube.",
	150: "The owner does not allow this video outside YouTube.",
};

async function youtube(el: HTMLElement, m: Media, ev: PlayerEvents, captions: boolean): Promise<Player> {
	const YT = await loadYouTube();
	const slot = document.createElement("div");
	el.append(slot);
	let watchdog: ReturnType<typeof setTimeout> | undefined;
	const p: any = await new Promise(resolve => {
		const player = new YT.Player(slot, {
			videoId: m.ref,
			width: "100%",
			height: "100%",
			playerVars: { controls: 0, disablekb: 1, playsinline: 1, rel: 0, origin: location.origin, ...(captions && { cc_load_policy: 1 }) },
			events: {
				onReady: () => resolve(player),
				onStateChange: (e: { data: number }) => {
					if (e.data === 0) ev.ended();
					ev.buffering(e.data === 3);
					if (e.data === 1 || e.data === 3) clearTimeout(watchdog);
				},
				onError: (e: { data: number }) => ev.error(YT_ERRORS[e.data] ?? "YouTube could not play this video."),
			},
		});
	});
	return {
		smooth: false,
		play() {
			p.playVideo();
			clearTimeout(watchdog);
			// YouTube does not say when autoplay was refused, so notice that nothing happened.
			watchdog = setTimeout(() => [-1, 2, 5].includes(p.getPlayerState?.()) && ev.blocked(), 3000);
		},
		pause() {
			clearTimeout(watchdog);
			p.pauseVideo();
		},
		paused: () => ![1, 3].includes(p.getPlayerState?.()),
		seek: s => p.seekTo(s, true),
		time: () => p.getCurrentTime?.() ?? 0,
		duration: () => p.getDuration?.() ?? 0,
		rate: r => p.setPlaybackRate(r),
		volume(v) {
			if (v === 0) p.mute();
			else {
				p.unMute();
				p.setVolume(v * 100);
			}
		},
		destroy() {
			clearTimeout(watchdog);
			p.destroy();
		},
	};
}

async function vimeo(el: HTMLElement, m: Media, ev: PlayerEvents): Promise<Player> {
	const { default: Vimeo } = await import("@vimeo/player");
	const [id, h] = m.ref.split("/");
	const slot = document.createElement("div");
	slot.className = "vimeo";
	el.append(slot);
	const p = new Vimeo(slot, { url: `https://vimeo.com/${id}${h ? `/${h}` : ""}`, controls: false, responsive: false } as any);
	let time = 0;
	let at = Date.now();
	let dur = 0;
	let isPaused = true;
	let rate = 1;
	const mark = (s: number) => {
		time = s;
		at = Date.now();
	};
	p.on("timeupdate", (d: any) => mark(d.seconds));
	p.on("seeked", (d: any) => mark(d.seconds));
	p.on("play", () => {
		mark(time);
		isPaused = false;
	});
	p.on("pause", () => (isPaused = true));
	p.on("ended", () => ev.ended());
	p.on("bufferstart", () => ev.buffering(true));
	p.on("bufferend", () => ev.buffering(false));
	// With a method it is only a refused command, such as a speed the owner does not allow.
	p.on("error", (e: any) => !e.method && ev.error("Vimeo could not play this video."));
	await p.ready();
	dur = await p.getDuration();
	const ignore = () => {};
	return {
		smooth: false,
		play: () => void p.play().catch((e: Error) => e.name === "NotAllowedError" && ev.blocked()),
		pause: () => void p.pause().catch(ignore),
		paused: () => isPaused,
		seek(s) {
			mark(s);
			p.setCurrentTime(s).catch(ignore);
		},
		time: () => (isPaused ? time : time + ((Date.now() - at) / 1000) * rate),
		duration: () => dur,
		rate(r) {
			rate = r;
			p.setPlaybackRate(r).catch(ignore);
		},
		volume: v => void p.setVolume(v).catch(ignore),
		destroy: () => void p.destroy().catch(ignore),
	};
}

export function createPlayer(el: HTMLElement, m: Media, ev: PlayerEvents, captions: boolean): Promise<Player> {
	if (m.kind === "youtube") return youtube(el, m, ev, captions);
	if (m.kind === "vimeo") return vimeo(el, m, ev);
	return html5(el, m, ev);
}
