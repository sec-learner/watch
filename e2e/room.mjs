// Two real browsers in one room: upload, sync, and a call where the second person joins late.
// Run: npm run build && node e2e/room.mjs   (needs Playwright's Chromium)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = mkdtempSync(join(tmpdir(), "watch-e2e-"));
const shots = process.env.SHOTS;
const port = 8099;
const base = `http://localhost:${port}`;
const clip = join(import.meta.dirname, "fixtures/clip.webm");

const start = () =>
	spawn("node", ["server/src/index.ts"], {
		env: { ...process.env, PORT: port, DATA_DIR: join(dir, "data"), PUBLIC_URL: base, STUN_URLS: "", APP_REPO: "" },
		stdio: "inherit",
	});
let server = start();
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
		await a.click(".tabs >> text=Settings");
		await a.screenshot({ path: join(shots, "settings.png") });
	}

	// ---- chat ----
	await b.fill("[name=text]", "nice scene");
	await a.click(".tabs >> text=Chat");
	await until("typing is shown", async () => (await a.locator(".typing").textContent()).includes("Ravi is typing"));
	await b.keyboard.press("Enter");
	await a.locator(".line", { hasText: "nice scene" }).hover();
	await a.click('.line:has-text("nice scene") [aria-label="Reply to Ravi"]');
	await a.fill("[name=text]", "the best one");
	await a.keyboard.press("Enter");
	await b.waitForSelector('.line:has-text("the best one") .quote:has-text("nice scene")');
	assert.equal(await a.locator(".typing").textContent(), "");
	console.log("ok  - reply shows what it answers");

	// ---- ready check ----
	await a.click("text=Ready check");
	await until("a ready check pauses the video", () => b.evaluate(() => document.querySelector(".mount video").paused));
	if (shots) await a.screenshot({ path: join(shots, "ready.png") });
	await b.click("text=I'm ready");
	await b.waitForSelector(".count");
	if (shots) await b.screenshot({ path: join(shots, "countdown.png") });
	await until("the countdown starts the video", () => a.evaluate(() => !document.querySelector(".mount video").paused && !document.querySelector(".count")));

	// ---- call ---- (the test microphones beep all the time)
	const loud = p => p.evaluate(() => document.querySelector(".mount video").volume);
	const full = 0.8;
	await until("the video gets quieter while someone talks", async () => (await loud(a)) < full * 0.3);
	await a.click('[aria-label="Call settings"]');
	if (shots) await a.screenshot({ path: join(shots, "callset.png") });
	await a.click("text=Lower the video when someone talks");
	await until("and loud again when that is turned off", async () => Math.abs((await loud(a)) - full) < 0.01);
	await a.fill('[aria-label="Volume of Ravi"]', "0.5");
	const voice = p => p.evaluate(() => [...document.querySelectorAll(".tile video")].map(v => [v.volume, v.muted]).find((_, i) => !document.querySelectorAll(".tile")[i].textContent.includes("You")));
	await until("one person can be made quieter", async () => String(await voice(a)) === "0.5,false");
	await a.fill('[aria-label="Volume of Ravi"]', "1.5");
	await until("above 100% the sound goes through the amplifier", async () => (await voice(a))[1] === true);
	await a.click("text=/Push to talk/");
	const micOff = () => b.locator('.tile:has-text("Asha") .label .icon').count();
	await until("push to talk starts muted", async () => (await micOff()) === 1);
	await a.locator(".talk").hover();
	await a.mouse.down();
	await until("holding the button turns the microphone on", async () => (await micOff()) === 0);
	await a.mouse.up();
	await until("letting go turns it off", async () => (await micOff()) === 1);
	await a.evaluate(() => document.activeElement?.blur());
	await a.keyboard.down("v");
	await until("the V key works too", async () => (await micOff()) === 0);
	await a.keyboard.up("v");
	await until("V released", async () => (await micOff()) === 1);
	await a.click('[aria-label="Call settings"]');

	// ---- large and sharp pictures ----
	const theirs = '.tile:has-text("Asha")';
	const size = () => b.locator(`${theirs} video`).evaluate(v => [v.videoWidth, v.videoHeight, v.clientWidth]);
	if (!(await a.locator('[aria-label="Turn camera off"]').count())) await a.click('[aria-label="Turn camera on"]');
	await until("the camera arrives in HD", async () => (await size())[0] === 1280);
	const small = (await size())[2];
	await b.click(`${theirs} [aria-label="Make larger"]`);
	await until("a picture can be made larger", async () => (await size())[2] > small * 1.5);
	await b.click(`${theirs} [aria-label="Show on the full screen"]`);
	await until("and fill the screen", () => b.evaluate(() => document.fullscreenElement?.classList.contains("tile")));
	await b.evaluate(() => document.exitFullscreen());
	// Held sideways, on an iPhone: it has no full screen for pages, so the player covers the page instead.
	const upright = b.viewportSize();
	await b.setViewportSize({ width: 844, height: 390 });
	await b.evaluate(() => (document.querySelector(".stage").requestFullscreen = undefined));
	await b.click('.stage [aria-label="Full screen"]');
	await b.waitForSelector(".stage.cover .mini .tile video");
	const covers = await b.locator(".stage").boundingBox();
	assert.deepEqual([covers.x, covers.y, covers.width, covers.height], [0, 0, 844, 390]);
	if (shots) await b.waitForTimeout(700).then(() => b.screenshot({ path: join(shots, "iphone.png") }));
	await b.click('.stage [aria-label="Full screen"]');
	await b.evaluate(() => delete document.querySelector(".stage").requestFullscreen);
	await b.setViewportSize(upright);
	console.log("ok  - an iPhone gets a full screen too");

	await b.click('.stage [aria-label="Full screen"]');
	await b.waitForSelector(".stage.full .mini .tile video");
	await a.click(".tabs >> text=Chat");
	await a.fill("[name=text]", "over the film");
	await a.keyboard.press("Enter");
	await b.waitForSelector('.stage.full .fresh p:has-text("over the film")');
	console.log("ok  - full screen shows small call pictures and new messages");
	const box = s => b.locator(s).first().boundingBox();
	const [film, bar, mini] = [await box(".stage.full .frame"), await box(".stage.full .controls"), await box(".mini .tile")];
	assert.ok(film.height + bar.height > (await b.evaluate(() => innerHeight)) - 5, "the film uses all the space");
	assert.ok(mini.y + mini.height <= bar.y, "the call pictures are above the controls");
	if (shots) await b.screenshot({ path: join(shots, "full.png") });
	await b.click('.stage [aria-label="Chat"]');
	await b.fill(".overchat [name=text]", "answer from full screen");
	if (shots) await b.screenshot({ path: join(shots, "fullchat.png") });
	await b.keyboard.press("Enter");
	await a.waitForSelector('.line:has-text("answer from full screen")');
	console.log("ok  - and the whole chat opens over the film");
	await b.click('.stage [aria-label="Full screen"]');
	await until("leaving full screen puts all away", async () => (await b.locator(".overchat, .mini").count()) === 0);
	await a.click('[aria-label="Share your screen"]');
	await until("a shared screen arrives", async () => (await b.locator(`${theirs}.wide.big video.fit`).count()) === 1 && (await size())[0] > 0);
	if (shots) await b.screenshot({ path: join(shots, "large.png"), fullPage: true });
	await a.click('[aria-label="Stop sharing"]');
	await until("and goes away again", async () => (await b.locator(`${theirs} .tools`).count()) === 0);

	await b.click("text=Leave");
	await until("leaving removes the tile", async () => (await a.locator(".tile").count()) === 1);
	assert.deepEqual(errors, []);

	// ---- chat after a restart ----
	server.kill();
	await new Promise(f => server.once("exit", f));
	server = start();
	await until("server is back", async () => (await fetch(`${base}/healthz`)).ok);
	await b.goto(a.url());
	await b.click(".tabs >> text=Chat");
	await b.waitForSelector('.line:has-text("the best one") .quote:has-text("nice scene")');
	console.log("ok  - chat is still there after a restart");
	console.log("all good");
} finally {
	await browser.close();
	server.kill();
}
