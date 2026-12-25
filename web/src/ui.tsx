import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { Visibility } from "../../shared/protocol.ts";

// ---- routing ----
export const route = signal(location.pathname);
addEventListener("popstate", () => (route.value = location.pathname));
export function go(to: string): void {
	history.pushState(null, "", to);
	route.value = location.pathname;
	scrollTo(0, 0);
}
export function Link(p: { to: string; class?: string; children: ComponentChildren }) {
	return (
		<a
			href={p.to}
			class={p.class}
			onClick={e => {
				if (e.ctrlKey || e.metaKey || e.shiftKey) return;
				e.preventDefault();
				go(p.to);
			}}
		>
			{p.children}
		</a>
	);
}

// ---- toasts ----
const toasts = signal<{ id: number; text: string; bad: boolean }[]>([]);
let n = 0;
export function toast(text: string, bad = false): void {
	const id = ++n;
	toasts.value = [...toasts.value.slice(-3), { id, text, bad }];
	setTimeout(() => (toasts.value = toasts.value.filter(t => t.id !== id)), 4500);
}
export const oops = (e: unknown) => toast(e instanceof Error ? e.message : String(e), true);
export const Toasts = () => (
	<div class="toasts" role="status">
		{toasts.value.map(t => (
			<div key={t.id} class={t.bad ? "toast bad" : "toast"}>
				{t.text}
			</div>
		))}
	</div>
);

// ---- theme ----
export const THEMES = ["dark", "midnight", "light"] as const;
export const theme = signal(localStorage.getItem("watch.theme") ?? "dark");
theme.subscribe(t => {
	document.documentElement.dataset.theme = t;
	localStorage.setItem("watch.theme", t);
});

// ---- small pieces ----
const PATHS = {
	play: "M7 4l13 8-13 8z",
	pause: "M7 4v16M17 4v16",
	next: "M5 4l11 8-11 8zM19 4v16",
	back: "M11 5l-7 7 7 7M4 12h16",
	replay: "M4 5v5h5M4.5 10a8 8 0 1 1-.4 5",
	forward: "M20 5v5h-5M19.5 10a8 8 0 1 0 .4 5",
	volume: "M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 0 1 0 6",
	muted: "M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6",
	full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
	chat: "M4 5h16v11H9l-5 4z",
	larger: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
	smaller: "M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6",
	pip: "M3 5h18v14H3zM12 12h7v5h-7z",
	mic: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
	micOff: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3M4 3l16 18",
	cam: "M3 7h12v10H3zM15 11l6-3v8l-6-3",
	camOff: "M3 7h12v10H3zM15 11l6-3v8l-6-3M3 3l18 18",
	screen: "M3 4h18v12H3zM8 20h8M12 16v4M12 13V7M9 10l3-3 3 3",
	phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z",
	close: "M6 6l12 12M18 6L6 18",
	up: "M12 19V5M6 11l6-6 6 6",
	down: "M12 5v14M6 13l6 6 6-6",
	more: "M12 5h.01M12 12h.01M12 19h.01",
	edit: "M4 20l1-5L16 4l4 4L9 19z",
	theater: "M3 6h18v12H3zM7 21h10",
	top: "M5 4h14M12 20V8M6 14l6-6 6 6",
	shuffle: "M3 7h4l10 10h4M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3M18 14l3 3-3 3",
	link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
	upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
	lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
	save: "M6 4h12v16l-6-4-6 4z",
	cc: "M3 5h18v14H3zM10.5 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3",
	send: "M4 12l16-8-5 16-4-7z",
	plus: "M12 5v14M5 12h14",
	tune: "M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4",
	reply: "M10 6l-6 6 6 6M4 12h10a6 6 0 0 1 6 6",
};
export type IconName = keyof typeof PATHS;
export const Icon = (p: { name: IconName }) => (
	<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
		<path d={PATHS[p.name]} />
	</svg>
);

export function IconButton(p: {
	icon: IconName;
	label: string;
	onClick: (e: MouseEvent) => void;
	on?: boolean;
	danger?: boolean;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			class={`ib${p.on ? " on" : ""}${p.danger ? " danger" : ""}`}
			title={p.label}
			aria-label={p.label}
			aria-pressed={p.on}
			disabled={p.disabled}
			onClick={p.onClick}
		>
			<Icon name={p.icon} />
		</button>
	);
}

export const Field = (p: { label: string; hint?: string; children: ComponentChildren }) => (
	<label class="field">
		<span>{p.label}</span>
		{p.children}
		{p.hint && <small>{p.hint}</small>}
	</label>
);

const WHO: Record<Visibility, [string, string]> = {
	private: ["Private: only people you let in", "Each invite link lets one person in. Anyone else has to ask first."],
	unlisted: ["Anyone with the link", "Not shown anywhere, but whoever gets the link can come in. Short custom links can be guessed."],
	public: ["Public", "Shown on the home page to everyone, with the video that is playing."],
};
export const WhoCanJoin = (p: { value: Visibility; disabled?: boolean; onChange: (v: Visibility) => void }) => (
	<Field label="Who can join" hint={WHO[p.value][1]}>
		<select value={p.value} disabled={p.disabled} onChange={e => p.onChange(e.currentTarget.value as Visibility)}>
			{Object.entries(WHO).map(([v, [label]]) => (
				<option key={v} value={v}>
					{label}
				</option>
			))}
		</select>
	</Field>
);

/** A form that blocks double submits and shows errors as a toast. */
export function Form(p: { onSubmit: (f: Record<string, string>) => Promise<unknown>; button: string; children: ComponentChildren }) {
	const [busy, setBusy] = useState(false);
	return (
		<form
			class="stack"
			onSubmit={async e => {
				e.preventDefault();
				if (busy) return;
				setBusy(true);
				const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
				await p.onSubmit(data).catch(oops);
				setBusy(false);
			}}
		>
			{p.children}
			<button class="primary" disabled={busy}>
				{busy ? "Please wait…" : p.button}
			</button>
		</form>
	);
}

export function clock(s: number): string {
	const t = Math.max(0, Math.floor(s));
	const h = Math.floor(t / 3600);
	const m = Math.floor(t / 60) % 60;
	return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(t % 60).padStart(2, "0")}`;
}
