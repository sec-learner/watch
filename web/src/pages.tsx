import { useEffect, useState } from "preact/hooks";
import type { RoomSummary, Upload, Visibility } from "../../shared/protocol.ts";
import { api, info, me } from "./api.ts";
import { MySettings } from "./prefs-panel.tsx";
import { copy, pickUpload, running, watch } from "./uploads.tsx";
import { Field, Form, go, Icon, Link, oops, toast, WhoCanJoin } from "./ui.tsx";

/** The path of a room, from a link or a code. Keeps the invite of a private room. */
const roomPath = (s: string) => {
	const [, id, invite = ""] = s.trim().match(/\/r\/([\w-]+)(#i=[\w-]+)?/) ?? [, s.trim()];
	return id && `/r/${encodeURIComponent(id.toLowerCase())}${invite}`;
};

function RoomCard(p: { r: RoomSummary; onDelete?: () => void; remove?: string }) {
	const { r } = p;
	return (
		<div class="roomcard">
			<Link to={`/r/${r.id}`} class="cardlink">
				<div class="thumb">{r.thumb && <img src={r.thumb} alt="" loading="lazy" />}</div>
				<div class="grow">
					<b>
						{r.title} {(r.locked || r.private) && <Icon name="lock" />}
					</b>
					<small>{r.playing ?? (r.locked ? "Has a password" : "Nothing playing")}</small>
					<small>{r.users === 1 ? "1 person" : `${r.users} people`}</small>
				</div>
			</Link>
			{p.onDelete && (
				<button class="quiet" onClick={p.onDelete}>
					{p.remove ?? "Delete"}
				</button>
			)}
		</div>
	);
}

export function HomePage() {
	const [rooms, setRooms] = useState<RoomSummary[]>([]);
	const [mine, setMine] = useState<RoomSummary[]>([]);
	const [saved, setSaved] = useState<RoomSummary[]>([]);
	const [permanent, setPermanent] = useState(false);
	const [visibility, setVisibility] = useState<Visibility>("unlisted");
	const account = me.value?.account;
	const load = () => {
		api.rooms().then(setRooms, () => {});
		api.savedRooms().then(setSaved, () => {});
		if (account) api.myRooms().then(setMine, () => {});
	};
	useEffect(() => {
		load();
		const t = setInterval(() => !document.hidden && load(), 15_000);
		return () => clearInterval(t);
	}, [account]);

	return (
		<div class="page">
			<section class="hero">
				<h1>Watch together, wherever you are.</h1>
				<p class="dim">Open a room, share the link, press play. Everyone sees the same moment, and you can talk while you watch.</p>
				<div class="row wrap">
					<button class="primary big" onClick={() => api.createRoom({}).then(r => go(`/r/${r.id}`), oops)}>
						Start a room
					</button>
					<form
						class="row"
						onSubmit={e => {
							e.preventDefault();
							const path = roomPath(String(new FormData(e.currentTarget).get("room")));
							if (path) go(path);
						}}
					>
						<input name="room" placeholder="Room link or code" aria-label="Room link or code" />
						<button>Join</button>
					</form>
					<button class="row big" disabled={running()} onClick={pickUpload}>
						<Icon name="upload" /> Upload a video
					</button>
				</div>
			</section>

			<details class="panel">
				<summary>Room with options</summary>
				<Form
					button="Create room"
					onSubmit={async f => {
						const r = await api.createRoom({ ...f, permanent, visibility });
						go(`/r/${r.id}`);
					}}
				>
					<Field label="Name">
						<input name="title" maxLength={60} placeholder="Friday movies" />
					</Field>
					<Field label="Custom link" hint="Letters, numbers, - and _. Leave empty for a random one.">
						<input name="id" maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{2,31}" placeholder="friday-movies" />
					</Field>
					<Field label="Password">
						<input name="password" type="password" autocomplete="new-password" placeholder="None" />
					</Field>
					<WhoCanJoin value={visibility} onChange={setVisibility} />
					<label class="check">
						<input
							type="checkbox"
							disabled={!account}
							checked={permanent}
							onChange={e => setPermanent(e.currentTarget.checked)}
						/>{" "}
						Keep this room {account ? "" : "(needs an account)"}
					</label>
				</Form>
			</details>

			{mine.length > 0 && (
				<section>
					<h2>Your rooms</h2>
					<div class="cards">
						{mine.map(r => (
							<RoomCard
								key={r.id}
								r={r}
								onDelete={() => confirm(`Delete “${r.title}”?`) && api.deleteRoom(r.id).then(load, oops)}
							/>
						))}
					</div>
				</section>
			)}
			{saved.length > 0 && (
				<section>
					<h2>Saved rooms</h2>
					<p class="dim">Only you can see this list.</p>
					<div class="cards">
						{saved.map(r => (
							<RoomCard key={r.id} r={r} remove="Remove" onDelete={() => api.unsaveRoom(r.id).then(load, oops)} />
						))}
					</div>
				</section>
			)}
			<section>
				<h2>Open now</h2>
				{rooms.length ? (
					<div class="cards">
						{rooms.map(r => (
							<RoomCard key={r.id} r={r} />
						))}
					</div>
				) : (
					<p class="dim">No public rooms right now. Start one with options and choose “Public”.</p>
				)}
			</section>
		</div>
	);
}

export function AccountPage() {
	const u = me.value!;
	const [tab, setTab] = useState<"in" | "up" | "forgot">("in");
	return (
		<div class="page narrow">
			<section class="panel">
				<h2>Your name</h2>
				<Form button="Save name" onSubmit={async f => (await api.rename(f.name), toast("Saved."))}>
					<Field label="Shown to people in your rooms">
						<input name="name" key={u.name} defaultValue={u.name} required minLength={2} maxLength={30} />
					</Field>
				</Form>
			</section>
			<section class="panel">
				<h2>Your settings</h2>
				<MySettings />
			</section>
			{u.account ? (
				<>
					<Library />
					<section class="panel">
						<h2>Email</h2>
						<Form key={u.email} button="Save email" onSubmit={async f => (await api.email(f.current, f.email), toast("Email saved."))}>
							<Field label="Email" hint="Only used to reset your password.">
								<input name="email" type="email" autocomplete="email" defaultValue={u.email} />
							</Field>
							<Field label="Current password">
								<input name="current" type="password" autocomplete="current-password" required />
							</Field>
						</Form>
					</section>
					<section class="panel">
						<h2>Change password</h2>
						<Form
							button="Change password"
							onSubmit={async f => {
								await api.password(f.current, f.password);
								toast("Password changed. Other devices were signed out.");
							}}
						>
							<Field label="Current password">
								<input name="current" type="password" autocomplete="current-password" required />
							</Field>
							<Field label="New password">
								<input name="password" type="password" autocomplete="new-password" required minLength={8} />
							</Field>
						</Form>
					</section>
					<button onClick={() => api.logout().catch(oops)}>Sign out</button>
				</>
			) : (
				<section class="panel">
					<h2>Account</h2>
					<p class="dim">Optional. It keeps your rooms and uploaded videos, also the ones you made as a guest.</p>
					<div class="seg">
						<button class={tab === "in" ? "on" : ""} onClick={() => setTab("in")}>
							Sign in
						</button>
						<button class={tab === "up" ? "on" : ""} onClick={() => setTab("up")}>
							Create account
						</button>
					</div>
					{tab === "in" && (
						<Form key="in" button="Sign in" onSubmit={f => api.login(f.login, f.password)}>
							<Field label="Name or email">
								<input name="login" autocomplete="username" required />
							</Field>
							<Field label="Password">
								<input name="password" type="password" autocomplete="current-password" required />
							</Field>
							{info.value?.mail && (
								<button type="button" class="quiet" onClick={() => setTab("forgot")}>
									Forgot your password?
								</button>
							)}
						</Form>
					)}
					{tab === "up" && (
						<Form key="up" button="Create account" onSubmit={f => api.register(f.name, f.email, f.password)}>
							<Field label="Name">
								<input name="name" autocomplete="username" required minLength={2} maxLength={30} />
							</Field>
							<Field label="Email" hint="Optional. Only used to reset your password.">
								<input name="email" type="email" autocomplete="email" />
							</Field>
							<Field label="Password" hint="At least 8 characters.">
								<input name="password" type="password" autocomplete="new-password" required minLength={8} />
							</Field>
						</Form>
					)}
					{tab === "forgot" && (
						<Form
							key="forgot"
							button="Send reset link"
							onSubmit={async f => {
								await api.forgot(f.email);
								toast("If that email has an account, a link is on its way.");
								setTab("in");
							}}
						>
							<Field label="Email">
								<input name="email" type="email" required />
							</Field>
						</Form>
					)}
				</section>
			)}
		</div>
	);
}

function Library() {
	const [list, setList] = useState<Upload[] | null>(null);
	const load = () => api.uploads().then(setList, oops);
	useEffect(() => void load(), []);
	return (
		<section class="panel">
			<h2>Your videos</h2>
			{list?.length ? (
				<ul class="list videos">
					{list.map(u => (
						<li key={u.id} class="row wrap">
							<span class="thumb">{u.thumb && <img src={u.thumb} alt="" loading="lazy" />}</span>
							<a class="grow clip" href={u.url} target="_blank" rel="noreferrer">
								{u.name}
							</a>
							<small title={new Date(u.created).toLocaleString()}>
								{Math.ceil(u.size / 1024 ** 2)} MB · {new Date(u.created).toLocaleDateString()}
							</small>
							<button class="quiet" onClick={() => watch(u).catch(oops)}>
								Watch
							</button>
							<button class="quiet" onClick={() => copy(u.url)}>
								Copy link
							</button>
							<button
								class="quiet"
								onClick={() => confirm(`Delete “${u.name}”?`) && api.deleteUpload(u.id).then(load, oops)}
							>
								Delete
							</button>
						</li>
					))}
				</ul>
			) : (
				<p class="dim">{list ? "Videos you upload are kept here." : "Loading…"}</p>
			)}
		</section>
	);
}

export function ResetPage() {
	return (
		<div class="page narrow">
			<section class="panel">
				<h2>Choose a new password</h2>
				<Form
					button="Save password"
					onSubmit={async f => {
						await api.reset(location.hash.slice(1), f.password);
						toast("Password changed.");
						go("/");
					}}
				>
					<Field label="New password">
						<input name="password" type="password" autocomplete="new-password" required minLength={8} />
					</Field>
				</Form>
			</section>
		</div>
	);
}

const LIBS = [
	["Preact, Signals, Vite, Fastify, ws, Vimeo Player SDK", "MIT"],
	["Nodemailer", "MIT-0"],
	["hls.js", "Apache-2.0"],
	["dash.js", "BSD-3-Clause"],
	["Space Grotesk typeface", "SIL Open Font License 1.1"],
];
export function AboutPage() {
	return (
		<div class="page narrow">
			<section class="panel">
				<h2>About</h2>
				<p>equzex watch plays videos from their original site, in sync for everyone in a room.</p>
				<h3>Privacy</h3>
				<ul>
					<li>Calls are encrypted between the people in them. The server only helps them connect and stores nothing.</li>
					<li>The last 100 chat messages of a room are kept on the server until the room is deleted or, for temporary rooms, closes. Daily backups are kept for a week.</li>
					<li>Uploaded videos can be opened by anyone who has their link.</li>
					<li>YouTube, Vimeo and other sites receive your IP address when their videos play here.</li>
				</ul>
				<h3>Upload rules</h3>
				<p>Only upload videos you own or are allowed to share.</p>
				<h3>Third-party work</h3>
				<ul>
					{LIBS.map(([n, l]) => (
						<li key={n}>
							{n} ({l})
						</li>
					))}
					<li>
						Sponsor times come from{" "}
						<a href="https://sponsor.ajay.app" target="_blank" rel="noreferrer">
							SponsorBlock
						</a>{" "}
						(CC BY-NC-SA 4.0)
					</li>
				</ul>
				<p class="dim">YouTube playback uses the YouTube IFrame player and is subject to the YouTube Terms of Service.</p>
			</section>
		</div>
	);
}
