// Two people watch one file, each in their own language.
// Run: npm run build && node e2e/languages.mjs   (needs ffmpeg and Playwright's Chromium)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = mkdtempSync(join(tmpdir(), "watch-lang-"));
const port = 8098;
const base = `http://localhost:${port}`;
const film = join(dir, "film.mkv");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=640x360:r=24:d=60", "-f", "lavfi", "-i", "sine=400:d=60", "-f", "lavfi", "-i", "sine=1600:d=60",
	"-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-pix_fmt", "yuv420p", "-c:a:0", "ac3", "-c:a:1", "aac",
	"-metadata:s:a:0", "language=hin", "-metadata:s:a:1", "language=eng", film]);
const server = spawn("node", ["server/src/index.ts"], {
	env: { ...process.env, PORT: port, DATA_DIR: join(dir, "data"), PUBLIC_URL: base, STUN_URLS: "", APP_REPO: "" },
	stdio: "inherit",
});
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const errors = [];
const person = async () => {
	const page = await (await browser.newContext({ viewport: { width: 1360, height: 820 } })).newPage();
	page.on("pageerror", e => errors.push(e.message));
	return page;
};
const until = async (what, fn) => {
	const end = Date.now() + 15_000;
	while (Date.now() < end) {
		if (await fn().catch(() => false)) return console.log("ok  -", what);
		await new Promise(f => setTimeout(f, 150));
	}
	throw new Error(`failed: ${what}`);
};
/** The strongest tone that comes out of the player. */
const tone = p =>
	p.evaluate(async () => {
		const v = document.querySelector(".mount video");
		const w = window;
		w.ctx ??= new AudioContext();
		if (w.of !== v) {
			w.of = v;
			w.node = w.ctx.createAnalyser();
			w.node.fftSize = 4096;
			w.ctx.createMediaElementSource(v).connect(w.node);
		}
		await new Promise(f => setTimeout(f, 300));
		const bins = new Uint8Array(w.node.frequencyBinCount);
		w.node.getByteFrequencyData(bins);
		const top = bins.indexOf(Math.max(...bins));
		return bins[top] < 60 ? 0 : Math.round((top * w.ctx.sampleRate) / w.node.fftSize);
	});
const near = (x, y) => Math.abs(x - y) < 40;

try {
	await until("server is up", async () => (await fetch(`${base}/healthz`)).ok);
	const a = await person();
	const b = await person();
	await a.goto(base);
	await a.click("text=Start a room");
	await a.waitForSelector(".stage");
	const chooser = a.waitForEvent("filechooser");
	await a.click("text=Upload");
	await (await chooser).setFiles(film);
	await a.waitForSelector(".lang");
	assert.deepEqual(await a.locator(".lang option").allTextContents(), ["Hindi", "English"]);
	await b.goto(a.url());
	await b.waitForSelector(".lang");
	await until("both start in the main language", async () => near(await tone(a), 400) && near(await tone(b), 400));
	await b.selectOption(".lang", { label: "English" });
	await until("one person switches to English", async () => near(await tone(b), 1600));
	assert.ok(near(await tone(a), 400), "the other person keeps Hindi");
	const time = p => p.evaluate(() => document.querySelector(".mount video").currentTime);
	await until("they are still in step", async () => Math.abs((await time(a)) - (await time(b))) < 0.4);
	await a.fill(".seek", "40");
	await until("also after a jump", async () => (await time(b)) > 40 && near(await tone(b), 1600) && near(await tone(a), 400));
	await b.reload();
	await b.waitForSelector(".lang");
	await until("the choice is remembered", async () => near(await tone(b), 1600));
	if (process.env.SHOTS) await b.screenshot({ path: join(process.env.SHOTS, "languages.png") });
	assert.deepEqual(errors, []);
	console.log("all good");
} finally {
	await browser.close();
	server.kill();
}
