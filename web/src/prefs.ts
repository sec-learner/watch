import { computed, type Signal, signal } from "@preact/signals";
import { emojiIn, REACTIONS } from "../../shared/protocol.ts";

/** Choices of one person, kept in this browser. */
function kept<T extends string | number | boolean>(key: string, first: T): Signal<T> {
	let start = first;
	try {
		const v = JSON.parse(localStorage.getItem(`watch.${key}`) ?? "null");
		if (typeof v === typeof first) start = v;
	} catch {}
	const s = signal<T>(start);
	s.subscribe(v => localStorage.setItem(`watch.${key}`, JSON.stringify(v)));
	return s;
}

export const chatOver = kept<boolean>("chatOver", true);
export const sounds = kept<boolean>("sounds", true);
export const soundVolume = kept<number>("soundVolume", 0.5);
/** 1 is the sound as it is, 3 is three times as loud. */
export const boost = kept<number>("boost", 1);
export const theater = kept<boolean>("theater", false);
export const captions = kept<boolean>("captions", false);
/** The emoji next to the video, one after another. Empty means the usual ones. */
export const reactions = kept<string>("reactions", "");
export const myReactions = computed(() => {
	const own = emojiIn(reactions.value);
	return own.length ? own : REACTIONS;
});

export const ACCENTS = { violet: "", blue: "#2f74e6", green: "#12875a", orange: "#c9540f", pink: "#cf3580", red: "#d43a48" } as const;
export const accent = kept<string>("accent", "violet");
accent.subscribe(a => {
	const c = ACCENTS[a as keyof typeof ACCENTS];
	if (c) document.documentElement.style.setProperty("--violet", c);
	else document.documentElement.style.removeProperty("--violet");
});

let ctx: AudioContext | undefined;
/** One context for everything here, because browsers only allow a few. */
export function audio(): AudioContext {
	ctx ??= new AudioContext();
	if (ctx.state === "suspended") ctx.resume().catch(() => {});
	return ctx;
}

/** Two short notes: rising for a message, falling when somebody wants to come in. */
export function ding(kind: "message" | "knock" = "message"): void {
	if (!sounds.value) return;
	try {
		const c = audio();
		// Without a click on the page yet the browser would play it much later.
		if (c.state !== "running") return;
		(kind === "message" ? [660, 880] : [784, 523]).forEach((hz, i) => {
			const o = c.createOscillator();
			const g = c.createGain();
			const at = c.currentTime + i * 0.09;
			o.frequency.value = hz;
			g.gain.setValueAtTime(0, at);
			g.gain.linearRampToValueAtTime(soundVolume.value * 0.25, at + 0.01);
			g.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
			o.connect(g).connect(c.destination);
			o.start(at);
			o.stop(at + 0.25);
		});
	} catch {
		// No sound device.
	}
}
