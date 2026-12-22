import { enough } from "../src/convert.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-unit-"));
const { archiveFile, cleanMedia, isoDuration, parseLink } = await import("../src/media.ts");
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
	assert.deepEqual(m, { kind: "file", ref: "https://a.b/x.mp4", title: "a b", thumb: undefined, duration: undefined });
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
