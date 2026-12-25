import "@fontsource-variable/space-grotesk";
import "./style.css";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api, ensureSession, me } from "./api.ts";
import { AccountPage, AboutPage, HomePage, ResetPage } from "./pages.tsx";
import { RoomPage } from "./room.tsx";
import { UploadBox } from "./uploads.tsx";
import { Link, route, Toasts } from "./ui.tsx";

function App() {
	const [error, setError] = useState("");
	const start = () => {
		setError("");
		Promise.all([ensureSession(), api.info()]).catch(e => setError(e.message));
	};
	useEffect(start, []);
	const path = route.value;
	const inRoom = path.match(/^\/r\/([\w-]+)\/?$/);

	let page = <p class="center dim">Loading…</p>;
	if (error)
		page = (
			<div class="center stack">
				<p>{error}</p>
				<button onClick={start}>Try again</button>
			</div>
		);
	else if (me.value) {
		if (inRoom) page = <RoomPage key={inRoom[1]} id={inRoom[1].toLowerCase()} />;
		else if (path === "/") page = <HomePage />;
		else if (path === "/account") page = <AccountPage />;
		else if (path === "/reset") page = <ResetPage />;
		else if (path === "/about") page = <AboutPage />;
		else page = <p class="center">This page does not exist.</p>;
	}
	return (
		<>
			<header class="top">
				<Link to="/" class="brand">
					<img src="/icon.svg" alt="" />
					<b>equzex</b>
				</Link>
				<span class="grow" />
				<Link to="/account" class="who">
					{me.value ? me.value.name : ""}
				</Link>
			</header>
			<main class={inRoom ? "wide" : ""}>{page}</main>
			{!inRoom && (
				<footer>
					<Link to="/about">About and licenses</Link>
				</footer>
			)}
			<UploadBox />
			<Toasts />
		</>
	);
}

render(<App />, document.getElementById("app")!);
