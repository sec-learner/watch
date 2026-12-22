// Two real browsers in one room: upload, sync, and a call where the second person joins late.
// Run: npm run build && node e2e/room.mjs   (needs Playwright's Chromium and ffmpeg)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = mkdtempSync(join(tmpdir(), "watch-e2e-"));
const shots = process.env.SHOTS;
const port = 8099;
const base = `http://localhost:${port}`;
const clip = join(dir, "clip.webm");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=640x360:r=24:d=40", "-f", "lavfi", "-i", "sine=d=40", "-c:v", "libvpx", "-b:v", "400k", "-c:a", "libopus", clip]);

const server = spawn("node", ["server/src/index.ts"], {
	env: { ...process.env, PORT: port, DATA_DIR: join(dir, "data"), PUBLIC_URL: base, STUN_URLS: "" },
	stdio: "inherit",
});
const browser = await chromium.launch({
	args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const errors = [];
async function person(viewport) {
	const ctx = await browser.newContext({ viewport, permissions: ["camera", "microphone"] });
	const page = await ctx.newPage();
	page.on("pageerror", e => errors.push(e.message));
	page.on("console", m => m.type() === "error" && errors.push(m.text()));
	return page;
}
const time = p => p.evaluate(() => document.querySelector(".mount video").currentTime);
const until = async (what, fn) => {
	const end = Date.now() + 15_000;
	while (Date.now() < end) {
		if (await fn().catch(() => false)) return console.log("ok  -", what);
		await new Promise(f => setTimeout(f, 150));
	}
	if (shots) await a.screenshot({ path: join(shots, "failed.png") });
	throw new Error(`failed: ${what}`);
};
/** Frames are really arriving in the other person's tile, not just a black box. */
const sees = (p, name) =>
	p.evaluate(async n => {
		const tile = [...document.querySelectorAll(".tile")].find(t => t.textContent.includes(n));
		const v = tile?.querySelector("video:not(.off)");
		if (!v) return false;
		const f = () => v.getVideoPlaybackQuality().totalVideoFrames;
		const x = f();
		await new Promise(r => setTimeout(r, 500));
		return f() > x;
	}, name);
const rename = async (p, name) => {
	await p.goto(`${base}/account`);
	await p.fill("input[name=name]", name);
	await p.click("text=Save name");
	await p.waitForSelector(`.who:has-text("${name}")`);
};

let a;
try {
	await until("server is up", async () => (await fetch(`${base}/healthz`)).ok);
	a = await person({ width: 1360, height: 820 });
	const b = await person({ width: 390, height: 844 });
	await rename(a, "Asha");
	await rename(b, "Ravi");
	await a.goto(base);
	if (shots) await a.screenshot({ path: join(shots, "home.png") });
	await a.click("text=Start a room");
	await a.waitForSelector(".stage");
	const chooser = a.waitForEvent("filechooser");
	await a.click("text=Upload");
	await (await chooser).setFiles(clip);
	await until("uploaded video plays", async () => (await time(a)) > 1);

	await a.click("text=Start call");
	await a.click('[aria-label="Turn camera on"]');
	await a.waitForSelector(".tile video:not(.off)");

	await b.goto(a.url());
	await until("second person is in sync", async () => Math.abs((await time(a)) - (await time(b))) < 0.4 && (await time(b)) > 2);
	await b.click("text=/Join call/");
	await until("newcomer sees the camera that was already on", () => sees(b, "Asha"));
	await b.click('[aria-label="Turn camera on"]');
	await until("first person sees the newcomer", () => sees(a, "Ravi"));
	await until("call is connected", async () => !(await a.locator(".tiles").textContent()).includes("connecting"));
	await a.click('[aria-label="Turn camera off"]');
	await until("camera off hides the video", async () => !(await sees(b, "Asha")));
	await a.click('[aria-label="Turn camera on"]');
	await until("camera on brings it back", () => sees(b, "Asha"));

	await a.click('[aria-label="Pause"]');
	await until("pause reaches everyone", () => b.evaluate(() => document.querySelector(".mount video").paused));
	await a.fill(".seek", "20");
	await until("seek reaches everyone", async () => Math.abs((await time(b)) - 20) < 0.4);
	await a.click(".tabs >> text=Chat");
	await a.fill("[name=text]", "look at 0:05 <b>x</b>");
	await a.keyboard.press("Enter");
	await b.click(".tabs >> text=Chat");
	await b.click(".lines >> text=0:05");
	await until("a time in chat jumps the video", async () => Math.abs((await time(a)) - 5) < 0.4);
	await a.click('[aria-label="React 🔥"]');
	await b.waitForSelector(".floats span");
	if (shots) {
		await a.screenshot({ path: join(shots, "room.png") });
		await b.screenshot({ path: join(shots, "phone.png"), fullPage: true });
		await a.click(".tabs >> text=Room");
		await a.screenshot({ path: join(shots, "settings.png") });
	}
	await b.click("text=Leave");
	await until("leaving removes the tile", async () => (await a.locator(".tile").count()) === 1);
	assert.deepEqual(errors, []);
	console.log("all good");
} finally {
	await browser.close();
	server.kill();
}
