// Upload box, chat over the video, louder sound, queue menu, personal settings, and a guest who signs in.
// Run: npm run build && node e2e/extras.mjs   (needs Playwright's Chromium)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.env.SHOTS;
const port = 8096;
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), "watch-extras-"));
// Large enough for three chunks.
const film = join(dir, "film.webm");
writeFileSync(film, Buffer.concat([readFileSync(join(import.meta.dirname, "fixtures/clip.webm")), Buffer.alloc(18 * 1024 * 1024)]));
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/src/index.ts"], {
	env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", PUBLIC_URL: base, DATA_DIR: join(dir, "data"), APP_REPO: "" },
	stdio: "inherit",
});
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const errors = [];
let answer = "";
const person = async (name, viewport = { width: 1360, height: 820 }) => {
	const page = await (await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] })).newPage();
	page.setDefaultTimeout(10_000);
	page.on("pageerror", e => errors.push(e.message));
	page.on("dialog", d => d.accept(d.type() === "prompt" ? answer : undefined));
	await page.addInitScript(() => {
		// Keeps hold of the limiter, to measure what comes out of it.
		const make = AudioContext.prototype.createDynamicsCompressor;
		AudioContext.prototype.createDynamicsCompressor = function () {
			const n = make.call(this);
			window.meter = this.createAnalyser();
			n.connect(window.meter);
			return n;
		};
	});
	await page.goto(`${base}/account`);
	await page.fill("input[name=name]", name);
	await page.click("text=Save name");
	await page.waitForSelector(`.who:has-text("${name}")`);
	return page;
};
const shot = (p, name) => shots && p.screenshot({ path: join(shots, `${name}.png`) });
const until = async (what, fn) => {
	const end = Date.now() + 10_000;
	while (Date.now() < end) {
		if (await fn().catch(() => false)) return console.log("ok  -", what);
		await new Promise(f => setTimeout(f, 150));
	}
	throw new Error(`failed: ${what}`);
};
const loud = p =>
	p.evaluate(async () => {
		const d = new Float32Array(window.meter.fftSize);
		let max = 0;
		for (let i = 0; i < 12; i++) {
			window.meter.getFloatTimeDomainData(d);
			max = Math.max(max, ...d.map(Math.abs));
			await new Promise(f => setTimeout(f, 50));
		}
		return max;
	});

try {
	for (let i = 0; !(await fetch(`${base}/healthz`).catch(() => null))?.ok; i++) {
		assert.ok(i < 50, "server is up");
		await new Promise(f => setTimeout(f, 200));
	}
	const [a, b] = [await person("Asha"), await person("Ravi")];

	// ---- the upload goes on wherever you look ----
	await a.goto(base);
	await a.route("**/api/uploads/*?offset=*", async r => {
		await new Promise(f => setTimeout(f, 700));
		await r.continue().catch(() => {});
	});
	const chooser = a.waitForEvent("filechooser");
	await a.click("text=Upload a video");
	await (await chooser).setFiles(film);
	await a.click(".upbox >> text=Pause");
	await a.waitForSelector(".upbox >> text=/Paused/");
	const at = () => a.locator(".upbox small").textContent();
	const before = await at();
	await a.waitForTimeout(1200);
	assert.equal(await at(), before, "nothing moves while paused");
	await shot(a, "x-upload");
	await a.click(".upbox >> text=Resume");
	await a.click("text=Start a room");
	await a.waitForSelector(".stage");
	await a.click(".tabs >> text=Chat");
	await a.waitForSelector(".upbox >> text=It is ready.");
	console.log("ok  - an upload can pause, and goes on while you open a room");
	await a.click(".upbox >> text=Copy link");
	const link = await a.evaluate(() => navigator.clipboard.readText());
	assert.match(link, /\/media\/[0-9a-f]{24}\.webm$/);
	assert.match(await a.locator(".upbox").textContent(), /Kept for \d+ hours/);
	await a.click(".upbox >> text=Add to this room");
	await a.waitForSelector(".mount video");
	await a.click('.upbox [aria-label="Close"]');

	// ---- chat over the video, without full screen ----
	await b.goto(a.url());
	await b.waitForSelector(".mount video");
	await a.fill(".side [name=text]", "look at this");
	await a.keyboard.press("Enter");
	await b.waitForSelector('.stage:not(.full) .fresh p:has-text("look at this")');
	await b.locator(".stage").hover();
	await b.keyboard.press("t");
	await b.waitForSelector(".stage:not(.full) .overchat [name=text]:focus");
	await b.keyboard.type("typed over the video");
	await b.keyboard.press("Enter");
	await a.waitForSelector('.line:has-text("typed over the video")');
	await shot(b, "x-overchat");
	await b.keyboard.press("Escape");
	await b.waitForSelector(".overchat", { state: "detached" });
	console.log("ok  - messages float over the normal video, and T opens the chat there");

	// ---- choices for one person ----
	await b.click(".tabs >> text=Settings");
	await b.click("text=Only for me");
	const slider = '[aria-label="Louder video"]';
	await b.fill(slider, "1.1");
	await until("the louder sound comes out", async () => (await loud(b)) > 0.001);
	const quiet = await loud(b);
	await b.fill(slider, "3");
	await b.waitForTimeout(200);
	const strong = await loud(b);
	assert.ok(strong > quiet * 1.5, `louder: ${quiet} then ${strong}`);
	console.log("ok  - and it is louder at 300%");
	await b.click('[aria-label="Green"]');
	await b.click("text=Show new messages over the video");
	await shot(b, "x-mine");
	await b.click('[aria-label="Theater view"]');
	const wide = await b.locator(".stage").boundingBox();
	assert.ok(wide.width > 1200, "theater view uses the whole width");
	await shot(b, "x-theater");
	await b.reload();
	await b.waitForSelector(".room.theater");
	assert.equal(await b.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--violet").trim()), "#12875a");
	await a.fill(".side [name=text]", "hidden for Ravi");
	await a.keyboard.press("Enter");
	await b.click(".tabs >> text=Chat");
	await b.waitForSelector('.line:has-text("hidden for Ravi")');
	assert.equal(await b.locator(".fresh p").count(), 0);
	console.log("ok  - personal choices are kept and change nothing for others");

	// ---- the queue ----
	await a.click('[aria-label="Pause"]');
	await b.fill(".side [name=text]", `${link}`);
	await b.keyboard.press("Enter");
	await a.click('.line >> text=Add to queue');
	await a.click(".tabs >> text=Queue");
	await a.click(".item [aria-label^='More for']");
	answer = "1:30";
	await a.click(".more >> text=Start at…");
	await a.waitForSelector(".item >> text=starts at 1:30");
	await shot(a, "x-queue");
	await a.click(".tabs >> text=Settings");
	await a.fill("textarea", "Horror films, every Friday");
	await a.keyboard.press("Tab");
	await b.waitForSelector(".about >> text=Horror films, every Friday");
	await a.selectOption('.side select >> nth=1', "dj");
	await a.click("text=Intros");
	await until("the room keeps the choices", async () => a.locator("label", { hasText: "Intros" }).locator("input").isChecked());
	await shot(a, "x-room");
	answer = "Asha Devi";
	await a.click(".tabs >> text=People");
	await a.click('[aria-label="Change your name"]');
	await b.click(".tabs >> text=People");
	await b.waitForSelector(".person >> text=Asha Devi");
	console.log("ok  - queue menu, description, DJ mode, skip choices, new name");

	// ---- own reactions ----
	await a.click('[aria-label="Choose your emoji"]');
	await a.click('[aria-label="Remove 😢"]');
	await a.click('[aria-label="Pick 🍿"]');
	await a.fill('[aria-label="Another emoji"]', "x🦄");
	await a.click(".picker >> text=Add");
	await shot(a, "x-emoji");
	await a.click(".picker >> text=Done");
	assert.equal(await a.locator('.under [aria-label="React 😢"]').count(), 0);
	await a.click('[aria-label="React 🦄"]');
	await b.waitForSelector("text=🦄");
	assert.equal(await b.locator('[aria-label="React 🦄"]').count(), 0, "the choice is only for one person");
	await a.reload();
	await a.waitForSelector('[aria-label="React 🍿"]');
	console.log("ok  - everyone picks their own emoji");

	// ---- what a guest made goes into the account ----
	const id = a.url();
	await a.goto(`${base}/account`);
	await a.click("text=Create account");
	const form = a.locator("form", { has: a.locator('[autocomplete="new-password"]') }).last();
	await form.locator("input[name=name]").fill("Asha");
	await form.locator('[autocomplete="new-password"]').fill("password1");
	await form.locator("button.primary").click();
	await a.waitForSelector('.list >> text=film.webm');
	await shot(a, "x-library");
	await a.goto(id);
	await a.waitForSelector(".roomhead >> text=Save");
	await a.click(".tabs >> text=People");
	await a.waitForSelector(".person >> text=Owner");
	console.log("ok  - the room and the video of a guest belong to the new account");

	const c = await person("Phone", { width: 390, height: 844 });
	await c.goto(id);
	await c.waitForSelector(".mount video");
	await c.click('.stage [aria-label="Chat"]');
	await shot(c, "x-phone");
	assert.ok((await c.evaluate(() => document.documentElement.scrollWidth)) <= 390, "nothing sticks out on a phone");
	assert.deepEqual(errors, []);
	console.log("all good");
} catch (e) {
	console.error(e);
	if (shots) for (const [i, x] of browser.contexts().entries()) await x.pages()[0]?.screenshot({ path: join(shots, `x-failed${i}.png`) });
	process.exitCode = 1;
} finally {
	await browser.close();
	server.kill();
}
