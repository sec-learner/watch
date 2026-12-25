// A private room in real browsers: asking to come in, an invite for one person, saving the room.
// Run: npm run build && node e2e/private.mjs   (needs Playwright's Chromium)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.env.SHOTS;
const port = 8097;
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/src/index.ts"], {
	env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: mkdtempSync(join(tmpdir(), "watch-private-")) },
	stdio: "inherit",
});
const browser = await chromium.launch();
const errors = [];
const person = async (name, viewport = { width: 1360, height: 820 }) => {
	const page = await (await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] })).newPage();
	page.setDefaultTimeout(8000);
	page.on("pageerror", e => errors.push(e.message));
	page.on("dialog", d => d.accept());
	await page.goto(`${base}/account`);
	await page.fill("input[name=name]", name);
	await page.click("text=Save name");
	await page.waitForSelector(`.who:has-text("${name}")`);
	return page;
};
const shot = (p, name) => shots && p.screenshot({ path: join(shots, `${name}.png`) });

try {
	for (let i = 0; !(await fetch(`${base}/healthz`).catch(() => null))?.ok; i++) {
		assert.ok(i < 50, "server is up");
		await new Promise(f => setTimeout(f, 200));
	}
	const [a, b, c] = [await person("Asha"), await person("Ravi", { width: 390, height: 844 }), await person("Eve")];
	// Saving needs an account.
	await a.click(".tabs >> text=/Create account|Sign up/i").catch(() => a.click("text=/Create account/i"));
	await a.locator("form", { has: a.locator('[autocomplete="new-password"]') }).last().locator("input[name=name]").fill("Asha");
	await a.locator('[autocomplete="new-password"]').last().fill("password1");
	await a.locator("form", { has: a.locator('[autocomplete="new-password"]') }).last().locator("button.primary").click();
	await a.waitForSelector("text=/Sign out/i");

	await a.goto(base);
	await a.click("text=Room with options");
	await a.fill("[name=title]", "Family movies");
	await a.selectOption("details select", "private");
	await shot(a, "p-options");
	await a.click("text=Create room");
	await a.waitForSelector(".stage");
	const url = a.url();

	await b.goto(url);
	await b.waitForSelector("text=This room is private");
	assert.ok(!(await b.textContent("body")).includes("Family movies"), "the name stays inside");
	await shot(b, "p-waiting");
	await a.waitForSelector('.knocks:has-text("Ravi")');
	await shot(a, "p-knock");
	await a.click(".knocks >> text=Let in");
	await b.waitForSelector(".stage");
	console.log("ok  - asking to come in");

	await a.click(".roomhead >> text=Invite");
	await a.waitForSelector(".toast >> text=Invite copied");
	const invite = await a.evaluate(() => navigator.clipboard.readText());
	assert.match(invite, /\/r\/[\w-]+#i=[\w-]{20,}$/);
	await c.goto(invite);
	await c.waitForSelector(".stage");
	assert.equal(await c.evaluate(() => location.hash), "", "the used code is not in the address any more");
	const d = await person("Mallory");
	await d.goto(invite);
	await d.waitForSelector("text=This room is private");
	console.log("ok  - an invite lets one person in, not a second one");
	await a.click(".knocks >> text=No");
	await d.waitForSelector("text=You were not let in.");
	console.log("ok  - no means no");

	await a.click(".roomhead >> text=Save");
	await a.waitForSelector(".roomhead >> text=Save", { state: "detached" });
	await b.click(".roomhead >> text=Save");
	await b.waitForSelector(".roomhead >> text=Saved");
	await a.click(".tabs >> text=Settings");
	await a.waitForSelector("text=Allowed to come in");
	await shot(a, "p-settings");
	await b.goto(base);
	await b.waitForSelector('section:has-text("Only you can see this list") .roomcard:has-text("Family movies")');
	await shot(b, "p-home");
	await d.goto(base);
	await d.waitForSelector("text=No public rooms right now");
	assert.ok(!(await d.textContent("body")).includes("Family movies"));
	console.log("ok  - a saved room is on the own list only");

	await a.locator(".person", { hasText: "Eve" }).locator("text=Remove").click();
	await c.waitForSelector("text=You were removed from this room.");
	console.log("ok  - taken off the list means out");
	assert.deepEqual(errors, []);
	console.log("all good");
} finally {
	await browser.close();
	server.kill();
}
