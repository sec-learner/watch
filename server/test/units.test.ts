import { enough, soundNames } from "../src/convert.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-unit-"));
const { archiveFile, cleanMedia, isoDuration, parseLink, startTime } = await import("../src/media.ts");
const { fileName, isPublicIp, safeFetch } = await import("../src/fetch.ts");
const { Room, blankRoom } = await import("../src/room.ts");
const { allow } = await import("../src/limits.ts");
const { toVtt } = await import("../src/uploads.ts");

const vid = (n: number, duration?: number) => ({ kind: "file" as const, ref: `https://x.test/${n}.mp4`, title: `v${n}`, duration });
function makeRoom(present = ["a"]) {
	const r = new Room(blankRoom("room", "a", "Room", "unlisted", false), () => {});
	r.setPresent(present);
	return r;
}

test("links are recognised", () => {
	const id = "dQw4w9WgXcQ";
	for (const u of [
		`https://www.youtube.com/watch?v=${id}&t=3`, `https://youtu.be/${id}?si=x`,
		`https://m.youtube.com/shorts/${id}`, `https://www.youtube.com/live/${id}`,
		`https://www.youtube.com/watch?v=${id}&list=RD${id}`,
	]) assert.deepEqual(parseLink(u), { type: "youtube", id }, u);
	assert.equal(parseLink("https://www.youtube.com/playlist?list=PL1234567890")?.type, "playlist");
	assert.deepEqual(parseLink("https://vimeo.com/76979871/abcdef12"), { type: "vimeo", id: "76979871/abcdef12" });
	assert.equal(parseLink("https://a.b/x/master.m3u8?t=1")?.type, "hls");
	assert.equal(parseLink("https://a.b/x.mpd")?.type, "dash");
	assert.equal(parseLink("https://a.b/x.MP4")?.type, "file");
	assert.equal(parseLink("https://tube.example/w/abcdefghij12")?.type, "peertube");
	assert.equal(parseLink("javascript:alert(1)"), null);
	assert.equal(parseLink("hello"), null);
});

test("links from file sharing sites", () => {
	const id = "1HyOcPDV6_eLiwbCfMTYrj98he2Sqa5Fs";
	for (const u of [`file/d/${id}/view?usp=sharing`, `open?id=${id}`, `uc?export=download&id=${id}`])
		assert.deepEqual(parseLink(`https://drive.google.com/${u}`), { type: "drive", id }, u);
	assert.deepEqual(parseLink(`https://drive.google.com/file/d/${id}/view?resourcekey=0-abcDEF`), { type: "drive", id, key: "0-abcDEF" });
	assert.deepEqual(parseLink("https://www.dropbox.com/scl/fi/a1/My%20film.mp4?rlkey=k&dl=0"), { type: "file", url: "https://www.dropbox.com/scl/fi/a1/My%20film.mp4?rlkey=k&raw=1" });
	for (const u of ["https://mega.nz/file/a#b", "https://drive.google.com/drive/folders/1abc", "https://www.dropbox.com/scl/fo/a/b"])
		assert.equal(parseLink(u)?.type, "refused", u);
	assert.deepEqual(parseLink("https://archive.org/details/a_b/x%20y.avi"), { type: "archive", id: "a_b", file: "x y.avi" });
	const files = [{ name: "x y.avi" }, { name: "z.mp4", format: "h.264", original: "x y.avi" }, { name: "secret.mp4", private: "true" }];
	assert.equal(archiveFile(files, "x y.avi")?.name, "z.mp4");
	assert.equal(archiveFile(files)?.name, "z.mp4");
	assert.equal(fileName(`attachment; filename="a.mp4"; filename*=UTF-8''%C3%A9.mp4`), "é.mp4");
});

test("queue entries from clients are checked", () => {
	assert.equal(cleanMedia({ kind: "file", ref: "javascript:alert(1)", title: "x" }), null);
	assert.equal(cleanMedia({ kind: "file", ref: "http://a.b/x.mp4", title: "x" }), null);
	assert.equal(cleanMedia({ kind: "youtube", ref: "../../x", title: "x" }), null);
	assert.equal(cleanMedia({ kind: "evil", ref: "https://a.b" }), null);
	const m = cleanMedia({ kind: "file", ref: "https://a.b/x.mp4", title: " a\u202eb\n", thumb: "javascript:1", duration: -4, extra: 1 });
	assert.deepEqual(m, { kind: "file", ref: "https://a.b/x.mp4", title: "a b", thumb: undefined, duration: undefined, start: undefined });
});

test("private addresses are refused", async () => {
	for (const ip of ["127.0.0.1", "10.0.0.101", "172.17.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "100.64.1.1"])
		assert.equal(isPublicIp(ip), false, ip);
	assert.equal(isPublicIp("8.8.8.8"), true);
	assert.equal(isPublicIp("2606:4700::1111"), true);
	await assert.rejects(safeFetch("https://127.0.0.1/x"));
	await assert.rejects(safeFetch("https://[::1]/x"));
	await assert.rejects(safeFetch("https://localhost/x"));
	await assert.rejects(safeFetch("http://example.com/x"));
});

test("durations and subtitles", () => {
	assert.equal(isoDuration("PT1H2M3S"), 3723);
	assert.equal(isoDuration("P0D"), undefined);
	assert.match(toVtt("1\r\n00:00:01,500 --> 00:00:02,000\r\nHi"), /^WEBVTT\n\n1\n00:00:01\.500 --> 00:00:02\.000/);
	assert.throws(() => toVtt("not subtitles"));
});

test("queue order, vote, loop and repeat", () => {
	const r = makeRoom();
	r.add([vid(1), vid(2), vid(3)], "a", false);
	assert.equal(r.s.current?.title, "v1");
	assert.equal(r.s.play.playing, true);
	r.configure({ mode: "vote" }, 4);
	r.vote(r.s.queue[1].id, "a");
	r.advance(false);
	assert.equal(r.s.current?.title, "v3");
	assert.deepEqual(r.s.current?.votes, []);
	r.configure({ mode: "loop" }, 4);
	r.advance(false);
	assert.deepEqual([r.s.current?.title, ...r.s.queue.map(q => q.title)], ["v2", "v3"]);
	r.configure({ mode: "repeat" }, 4);
	r.advance(false);
	assert.equal(r.s.current?.title, "v2");
	r.advance(true);
	assert.equal(r.s.current?.title, "v3");
	r.stop();
});

test("skip needs half of the people, and leaving withdraws the vote", () => {
	const r = makeRoom(["a", "b", "c", "d"]);
	r.add([vid(1), vid(2)], "a", false);
	r.voteSkip("a");
	r.setPresent(["b", "c", "d"]);
	assert.equal(r.skipVotes.size, 0);
	r.voteSkip("b");
	assert.equal(r.s.current?.title, "v1");
	r.voteSkip("c");
	assert.equal(r.s.current?.title, "v2");
});

test("a finished video moves on by itself", async () => {
	const r = makeRoom();
	r.add([vid(1, 0.05), vid(2)], "a", false);
	await new Promise(f => setTimeout(f, 700));
	assert.equal(r.s.current?.title, "v2");
});

test("playback pauses when everyone leaves", () => {
	const r = makeRoom();
	r.add([vid(1)], "a", false);
	r.setPresent([]);
	assert.equal(r.s.play.playing, false);
});

test("nobody can raise themselves or act on equals", () => {
	const r = makeRoom();
	assert.throws(() => r.setRole({ uid: "x", role: 3, account: true }, 1, 3));
	assert.throws(() => r.setRole({ uid: "x", role: 0, account: false }, 3, 3));
	assert.throws(() => r.setRole({ uid: "a", role: 4, account: true }, 1, 3));
	r.setRole({ uid: "x", role: 0, account: false }, 2, 3);
	assert.equal(r.roleOf("x", false), 2);
	r.configure({ perms: { chat: 4, kick: 0, playback: 2 } }, 3);
	assert.deepEqual([r.s.perms.chat, r.s.perms.kick, r.s.perms.playback], [0, 3, 2]);
});

test("rate limiter refills", () => {
	assert.equal(allow("k", 1, 60, 0), true);
	assert.equal(allow("k", 1, 60, 10), false);
	assert.equal(allow("k", 1, 60, 1100), true);
});

test("a room stays behind a running conversion and continues by itself", t => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 });
	const run = (ms: number) => {
		for (let i = 0; i < ms; i += 100) t.mock.timers.tick(100);
	};
	let c: { ready: number; length: number; speed: number } | null = { ready: 40, length: 600, speed: 5 };
	const r = new Room(blankRoom("room", "a", "Room", "unlisted", false), () => {}, () => c);
	r.setPresent(["a"]);
	r.add([vid(1, 600)], "a", false);
	const id = r.s.current!.id;
	assert.equal(r.s.play.playing, true);
	run(20_000);
	assert.equal(r.s.play.playing, true);
	run(8_000);
	assert.deepEqual([r.s.play.playing, r.s.play.wait, Math.round(r.s.play.pos)], [false, true, 25]);
	r.play();
	assert.equal(r.s.play.playing, false, "nobody can start it early");
	c = { ready: 50, length: 600, speed: 5 };
	run(5_000);
	assert.equal(r.s.play.wait, true, "a little more is not enough");
	c = { ready: 60, length: 600, speed: 5 };
	run(2_000);
	assert.deepEqual([r.s.play.playing, r.s.play.wait], [true, undefined]);
	assert.equal(r.seek(300), 45);
	assert.equal(Math.round(r.s.play.pos), 45);
	run(1_000);
	assert.equal(r.s.play.wait, true);
	r.pause();
	assert.deepEqual([r.s.play.playing, r.s.play.wait], [false, undefined]);
	r.play();
	c = null;
	run(2_000);
	assert.equal(r.s.play.playing, true);
	assert.equal(r.seek(590), undefined);
	run(11_000);
	assert.notEqual(r.s.current?.id, id, "and it ends normally");
});

test("slow conversions need a longer head start", () => {
	assert.equal(enough({ ready: 29, length: 7200, speed: 10 }, 0), false);
	assert.equal(enough({ ready: 31, length: 7200, speed: 10 }, 0), true);
	assert.equal(enough({ ready: 1000, length: 7200, speed: 0.5 }, 0), false);
	assert.equal(enough({ ready: 4400, length: 7200, speed: 0.5 }, 0), true);
});

test("ready check: waits for everyone, then counts down and plays", t => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
	const r = makeRoom(["a", "b", "c"]);
	assert.throws(() => r.askReady("A", "a"), /Add a video first/);
	r.add([vid(1, 100)], "A", false);
	r.askReady("A", "a");
	assert.equal(r.state().play.playing, false);
	r.setReady("b", true);
	r.setReady("b", false);
	r.setReady("b", true);
	assert.equal(r.state().ready?.at, undefined);
	// The last one missing leaves: nobody waits for them.
	r.setPresent(["a", "b"]);
	assert.equal(r.state().ready?.at, 1_003_000);
	t.mock.timers.tick(3000);
	assert.equal(r.state().ready, undefined);
	assert.equal(r.state().play.playing, true);
	r.setPresent(["a", "b"]);
	r.askReady("B", "b");
	r.checkReady(true);
	r.pause();
	t.mock.timers.tick(5000);
	assert.equal(r.state().play.playing, false, "pause stops the countdown");
	r.askReady("B", "b");
	r.play();
	assert.equal(r.state().ready, undefined, "play does not wait any longer");
	r.stop();
});

test("names of the sounds in a file", () => {
	const s = (language?: string, title?: string) => ({ index: 0, codec_type: "audio", tags: { language, title } });
	assert.deepEqual(soundNames([s("hin", "DDP5.1 x"), s("eng"), s("eng"), s("und", 'Di"rector\n'), s()]), ["Hindi", "English", "English 2", "Di rector", "Audio 5"]);
});

test("a daily backup can be opened, and only a week is kept", async () => {
	const { dailyBackup } = await import("../src/backup.ts");
	const { config } = await import("../src/config.ts");
	const { register } = await import("../src/auth.ts");
	await register({ name: "Backed up", password: "password1" });
	for (let d = 1; d <= 9; d++) assert.ok(await dailyBackup(new Date(Date.UTC(2030, 0, d))));
	assert.equal(await dailyBackup(new Date(Date.UTC(2030, 0, 9))), null, "once a day");
	const files = fs.readdirSync(config.backupDir).sort();
	assert.equal(files.length, 7);
	assert.equal(files[0], "watch-2030-01-03.db");
	const { DatabaseSync } = await import("node:sqlite");
	const copy = new DatabaseSync(path.join(config.backupDir, files[6]), { readOnly: true });
	assert.equal((copy.prepare("SELECT name FROM users").get() as any).name, "Backed up");
	copy.close();
});

test("the newest app is read from a release", async () => {
	const { readRelease } = await import("../src/release.ts");
	const asset = { name: "equzex-watch.apk", browser_download_url: "https://github.com/x/y/releases/download/v1.2.0/equzex-watch.apk" };
	assert.deepEqual(readRelease({ tag_name: "v1.2.0", assets: [{ name: "notes.txt" }, asset] }), { version: "1.2.0", url: asset.browser_download_url });
	assert.equal(readRelease({ tag_name: "v1.2.0", assets: [] }), undefined);
	assert.equal(readRelease({ tag_name: "beta", assets: [asset] }), undefined);
	assert.equal(readRelease({ tag_name: "v1.2.0", assets: [{ ...asset, browser_download_url: "javascript:1.apk" }] }), undefined);
});

test("times in links and .ass subtitles are read", () => {
	assert.equal(startTime("https://youtu.be/dQw4w9WgXcQ?t=90"), 90);
	assert.equal(startTime("https://youtu.be/dQw4w9WgXcQ?si=x&t=1m30s"), 90);
	assert.equal(startTime("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2s"), 3602);
	assert.equal(startTime("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), undefined);
	const ass = "[Script Info]\r\nTitle: x\r\n\r\n[Events]\r\nFormat: Layer, Start, End, Style, Text\r\n" +
		"Dialogue: 0,0:00:03.00,0:00:04.50,Default,Second\r\nDialogue: 0,0:00:01.00,0:00:02.00,Default,{\\an8\\b1}Hi, <you>\\NAll\r\n";
	assert.equal(toVtt(ass), "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi, &lt;you>\nAll\n\n00:00:03.000 --> 00:00:04.500\nSecond\n");
	// A hostile file must not keep the server busy.
	const began = Date.now();
	assert.throws(() => toVtt(`[Script Info]\n[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,${"{".repeat(900_000)}\nDialogue: x`.replace("0:00:02.00", "bad")));
	toVtt(`[Script Info]\n[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,${"{".repeat(900_000)}`);
	assert.ok(Date.now() - began < 1500);
});

test("reactions are one emoji each", async () => {
	const { EMOJI, REACTIONS, emojiIn, isEmoji } = await import("../../shared/protocol.ts");
	for (const e of [...EMOJI, ...REACTIONS, "👍🏽", "👨‍👩‍👧", "🇮🇳", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "1️⃣"]) assert.ok(isEmoji(e), e);
	for (const e of ["", "a", "1", "😂😂", "😂 hi", "<b>", undefined, 5, {}, "❤️" + "‍❤️".repeat(40)]) assert.ok(!isEmoji(e), String(e));
	assert.deepEqual(emojiIn("a❤️ 👍🏽1👨‍👩‍👧🇮🇳 ❤️"), ["❤️", "👍🏽", "👨‍👩‍👧", "🇮🇳"]);
	assert.equal(emojiIn(EMOJI.join("")).length, 8);
});
