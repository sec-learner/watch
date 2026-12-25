import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import WebSocket from "ws";
import type { ClientMsg, ServerMsg } from "../../shared/protocol.ts";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "watch-api-"));
process.env.TURN_URLS = "turn:turn.test:3478";
process.env.TURN_SECRET = "s3cret";
const { buildApp } = await import("../src/app.ts");
const { canConvert } = await import("../src/convert.ts");
const { findSession, newGuest, register } = await import("../src/auth.ts");
const { createRoom } = await import("../src/hub.ts");
const { blankRoom } = await import("../src/room.ts");
// Called directly where a test needs more uploads than the rate limit allows one address.
const { start: startUpload } = await import("../src/uploads.ts");
const noFfmpeg = (await canConvert) ? false : "ffmpeg is not installed";
const app = await buildApp();
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
after(() => app.close());

async function call(method: string, url: string, token?: string, body?: unknown, type = "application/json") {
	const r = await fetch(base + url, {
		method,
		headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { "content-type": type }) },
		body: body === undefined ? undefined : type === "application/json" ? JSON.stringify(body) : (body as any),
	});
	return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
const guest = async (name: string) => (await call("POST", "/api/session", undefined, { name })).body.token as string;
const newRoom = async (token: string, extra = {}) => (await call("POST", "/api/rooms", token, extra)).body.id as string;

class Client {
	ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
	seen: ServerMsg[] = [];
	private waiting: (() => void)[] = [];
	constructor(token: string, room: string, password?: string, extra: { knock?: boolean; invite?: string } = {}) {
		this.ws.on("open", () => this.send({ t: "hello", token, room, password, ...extra }));
		this.ws.on("message", m => {
			this.seen.push(JSON.parse(String(m)));
			for (const w of this.waiting.splice(0)) w();
		});
	}
	send(m: ClientMsg) {
		this.ws.send(JSON.stringify(m));
	}
	/** Takes the first message that fits, waiting for it when needed. */
	async take<T extends ServerMsg["t"]>(t: T, fits: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true) {
		const until = Date.now() + 3000;
		for (;;) {
			const i = this.seen.findIndex(m => m.t === t && fits(m as any));
			if (i >= 0) return this.seen.splice(i, 1)[0] as Extract<ServerMsg, { t: T }>;
			if (Date.now() > until) throw new Error(`no ${t}; got ${JSON.stringify(this.seen).slice(0, 500)}`);
			await new Promise<void>(f => {
				this.waiting.push(f);
				setTimeout(f, 200);
			});
		}
	}
}
const yt = { kind: "youtube" as const, ref: "dQw4w9WgXcQ", title: "Song", duration: 200 };

test("accounts: register, sign in, change password, sign out", async () => {
	const reg = await call("POST", "/api/auth/register", undefined, { name: "Asha", email: "a@x.test", password: "password1" });
	assert.equal(reg.status, 200);
	assert.equal((await call("POST", "/api/auth/register", undefined, { name: "asha", password: "password1" })).status, 409);
	assert.equal((await call("POST", "/api/auth/login", undefined, { login: "Asha", password: "nope" })).status, 401);
	const t = (await call("POST", "/api/auth/login", undefined, { login: "a@x.test", password: "password1" })).body.token;
	assert.equal((await call("GET", "/api/me", t)).body.account, true);
	const fresh = await call("POST", "/api/auth/password", t, { current: "password1", password: "password2" });
	assert.equal(fresh.status, 200);
	assert.equal((await call("GET", "/api/me", t)).status, 401);
	await call("POST", "/api/auth/logout", fresh.body.token);
	assert.equal((await call("GET", "/api/me", fresh.body.token)).status, 401);
});

test("two people share playback, queue and chat", async () => {
	const ta = await guest("A");
	const id = await newRoom(ta, { title: "Movie night" });
	const a = new Client(ta, id);
	const w = await a.take("welcome");
	assert.equal(w.room.title, "Movie night");
	const b = new Client(await guest("B"), id);
	await b.take("welcome");
	a.send({ t: "add", items: [yt, { ...yt, title: "Second" }] });
	const r = await b.take("room", m => m.room.current !== null);
	assert.equal(r.room.current?.title, "Song");
	assert.equal(r.room.queue.length, 1);
	b.send({ t: "seek", pos: 50 });
	assert.equal((await a.take("room", m => m.room.play.pos === 50)).room.play.playing, true);
	b.send({ t: "skip" });
	assert.equal((await b.take("error")).code, "forbidden");
	b.send({ t: "chat", text: "hello" });
	assert.equal((await a.take("chat", m => m.line.uid !== undefined)).line.text, "hello");
	b.send({ t: "role", uid: w.uid, role: 0 });
	assert.equal((await b.take("error")).code, "forbidden");
	const bId = (await a.take("members", m => m.members.length === 2)).members.find(m => m.name === "B");
	a.send({ t: "kick", cid: bId!.cid });
	assert.equal((await b.take("error")).code, "kicked");
	a.ws.close();
});

test("password rooms and hidden details", async () => {
	const t = await guest("Owner");
	const id = await newRoom(t, { visibility: "public", password: "open", title: "Secret" });
	const own = new Client(t, id);
	const w = await own.take("welcome");
	assert.equal(w.room.locked, true);
	assert.ok(!JSON.stringify(w).includes('"pass"') && !JSON.stringify(w).includes('"owner"'));
	own.send({ t: "add", items: [yt] });
	await own.take("room", m => m.room.current !== null);
	const listed = (await call("GET", "/api/rooms")).body.find((r: any) => r.id === id);
	assert.equal(listed.playing, null);
	const g = await guest("G");
	assert.equal((await new Client(g, id).take("error")).code, "password");
	assert.equal((await new Client(g, id, "bad").take("error")).message, "Wrong password.");
	await new Client(g, id, "open").take("welcome");
	own.ws.close();
});

test("call: the newcomer learns who is in and with which camera state", async () => {
	const ta = await guest("A");
	const id = await newRoom(ta);
	const a = new Client(ta, id);
	const wa = await a.take("welcome");
	a.send({ t: "callJoin", state: { mic: true, cam: true, screen: false } });
	assert.deepEqual((await a.take("callPeers")).peers, []);
	const b = new Client(await guest("B"), id);
	const wb = await b.take("welcome");
	assert.equal(wb.members.find(m => m.cid === wa.cid)?.call?.cam, true);
	b.send({ t: "signal", to: wa.cid, data: "too early" });
	b.send({ t: "callJoin", state: { mic: true, cam: false, screen: false } });
	assert.deepEqual((await b.take("callPeers")).peers, [wa.cid]);
	b.send({ t: "signal", to: wa.cid, data: { sdp: 1 } });
	const s = await a.take("signal");
	assert.deepEqual([s.from, s.data], [wb.cid, { sdp: 1 }]);
	b.ws.close();
	await a.take("members", m => m.members.length === 1);
	a.ws.close();
});

test("turn login matches what coturn computes", async () => {
	const { body } = await call("GET", "/api/ice", await guest("T"));
	const turn = body.iceServers.at(-1);
	assert.equal(turn.credential, crypto.createHmac("sha1", "s3cret").update(turn.username).digest("base64"));
	assert.ok(Number(turn.username.split(":")[0]) > Date.now() / 1000);
});

test("uploads: resume, wrong type, ownership, range requests", async () => {
	const t = await guest("U");
	const other = await guest("V");
	const data = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), crypto.randomBytes(1000)]);
	const { id } = (await call("POST", "/api/uploads", t, { name: "clip.mp4", size: data.length })).body;
	const bin = "application/octet-stream";
	assert.equal((await call("PUT", `/api/uploads/${id}?offset=0`, t, data.subarray(0, 400), bin)).body.offset, 400);
	assert.equal((await call("PUT", `/api/uploads/${id}?offset=0`, t, data.subarray(0, 400), bin)).status, 409);
	assert.equal((await call("GET", `/api/uploads/${id}`, other)).status, 404);
	assert.equal((await fetch(`${base}/media/${id}.part`)).status, 404);
	assert.equal((await call("GET", `/api/uploads/${id}`, t)).body.offset, 400);
	const done = await call("PUT", `/api/uploads/${id}?offset=400`, t, data.subarray(400), bin);
	assert.ok(done.body.upload.url.endsWith(`/media/${id}.mp4`));
	const part = await fetch(`${base}/media/${id}.mp4`, { headers: { range: "bytes=4-7" } });
	assert.equal(part.status, 206);
	assert.equal(await part.text(), "ftyp");
	assert.equal((await call("DELETE", `/api/uploads/${id}`, other)).status, 404);
	assert.equal((await call("DELETE", `/api/uploads/${id}`, t)).status, 200);
	const bad = (await call("POST", "/api/uploads", t, { name: "x.mp4", size: 200 })).body.id;
	assert.equal((await call("PUT", `/api/uploads/${bad}?offset=0`, t, Buffer.alloc(200, "<script>"), bin)).status, 400);
	assert.equal((await call("POST", "/api/uploads", t, { name: "x.html", size: 200 })).status, 400);
});

const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

test("other video formats become a stream", { skip: noFfmpeg, timeout: 120_000 }, async () => {
	const t = await guest("F");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-formats-"));
	const src = path.join(dir, "src.mkv");
	ff(["-f", "lavfi", "-i", "testsrc=s=322x180:r=12:d=3", "-f", "lavfi", "-i", "sine=d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "ac3", src]);
	const make: Record<string, string[]> = {
		"a.mkv": ["-c", "copy"],
		"b.avi": ["-c:v", "mpeg4", "-c:a", "mp3"],
		"c.wmv": ["-c:v", "wmv2", "-c:a", "wmav2"],
		"d.flv": ["-c:v", "copy", "-c:a", "aac"],
		"e.3gp": ["-c:v", "copy", "-c:a", "aac"],
		"f.mpg": ["-r", "25", "-c:v", "mpeg2video", "-c:a", "mp2"],
		"g.ts": ["-c:v", "copy", "-c:a", "aac"],
		"h.mov": ["-c:v", "mpeg4", "-c:a", "pcm_s16le"],
		"i.mp4": ["-c", "copy"],
		// Surround sound is silent on some phones, so it becomes stereo.
		"j.mp4": ["-c:v", "copy", "-af", "aformat=channel_layouts=5.1", "-c:a", "aac"],
	};
	for (const [name, args] of Object.entries(make)) {
		const file = path.join(dir, name);
		ff(["-i", src, ...args, file]);
		const data = fs.readFileSync(file);
		const { id } = await startUpload(findSession(t)!, { name, size: data.length });
		let r = await call("PUT", `/api/uploads/${id}?offset=0`, t, data, "application/octet-stream");
		assert.equal(r.body.converting, 0, name);
		for (let i = 0; i < 300 && !r.body.upload; i++) {
			await new Promise(f => setTimeout(f, 100));
			r = await call("GET", `/api/uploads/${id}`, t);
			assert.equal(r.status, 200, `${name}: ${r.body?.error}`);
		}
		assert.ok(r.body.upload.url.endsWith(`/media/${id}.m3u8`), name);
		const list = await fetch(`${base}/media/${id}.m3u8`);
		assert.equal(list.headers.get("cache-control"), "no-store");
		assert.match(await list.text(), /#EXT-X-ENDLIST/, name);
		const out = path.join(dir, `${name}.out.mp4`);
		fs.writeFileSync(out, Buffer.from(await (await fetch(`${base}/media/${id}.m4s`)).arrayBuffer()));
		const info = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,channels:format=duration", "-of", "default=nw=1:nk=1", out]).toString().trim().split("\n");
		assert.equal(info[0], "h264", name);
		assert.equal(info[1], "aac", name);
		assert.ok(Number(info[2]) <= 2, name);
		assert.ok(Math.abs(Number(info[3]) - 3) < 0.6, `${name}: ${info[3]} s`);
	}
	assert.deepEqual(fs.readdirSync(path.join(process.env.DATA_DIR!, "media")).filter(f => /\.(part|mkv|avi|wmv)$/.test(f)), []);

	// A playlist dressed up as a video must not make the server open other files or addresses.
	const trick = Buffer.from("#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:1/x.ts\n".padEnd(200, "#"));
	const { id } = await startUpload(findSession(t)!, { name: "x.mkv", size: trick.length });
	let r = await call("PUT", `/api/uploads/${id}?offset=0`, t, trick, "application/octet-stream");
	for (let i = 0; i < 100 && r.status === 200; i++) {
		await new Promise(f => setTimeout(f, 100));
		r = await call("GET", `/api/uploads/${id}`, t);
	}
	assert.equal(r.status, 422);
});

test("Drive links are signed and cannot be changed", async () => {
	const id = "1HyOcPDV6_eLiwbCfMTYrj98he2Sqa5Fs";
	assert.equal((await call("POST", "/api/drive", undefined, { id })).status, 401);
	const { token } = (await call("POST", "/api/session", undefined, { name: "D" })).body;
	assert.equal((await call("POST", "/api/drive", token, { id: "../x" })).status, 400);
	const url = (await call("POST", "/api/drive", token, { id })).body.url as string;
	assert.equal((await call("GET", url.replace("1Hy", "1Hz"))).status, 403);
	assert.equal((await call("GET", url.replace(/until=\d/, "until=9"))).status, 403);
	assert.equal((await call("GET", `/api/drive?id=${id}`)).status, 403);
});

test("no token, no access; internal details stay inside", async () => {
	assert.equal((await call("GET", "/api/uploads")).status, 401);
	assert.equal((await call("POST", "/api/rooms", await guest("x"), { permanent: true })).status, 401);
	assert.equal((await call("GET", "/metrics")).status, 404);
	assert.equal((await fetch(`${base}/media/..%2fwatch.db`)).status >= 400, true);
	assert.equal((await new Client("bad", "nope").take("error")).code, "auth");
});

test("import from the previous site: old passwords, rooms and videos", async () => {
	const { importOld } = await import("../src/import.ts");
	const old = fs.mkdtempSync(path.join(os.tmpdir(), "watch-old-"));
	const video = "0f8fad5b-d9cb-469f-a165-70867728950e";
	fs.writeFileSync(path.join(old, `${video}.mp4`), "old video");
	// Made with the argon2 package that the previous site used.
	const pass = {
		salt: "SPb5krgM6mbhXP8dWdzo9IH/Yb3r4phrzUFgX1g0r8UhlXsgnOejpDAeQvhYGtqPEexT1Qxlg4dYqxh7BMEiTDeMIGmE8eyTMe2VwBe54ijUgx9wWUYnZXacx7pe8jzdKHIbR0+v0fHu5uzvakfpk2/AUaha3J9ytO6vKsv9Kpg=",
		hash: "JGFyZ29uMmlkJHY9MTkkbT02NTUzNix0PTMscD00JHdlTUYwcnYrem9lTWNOZFJOOWVobEEkMUFBNTl0MXJYeW5DVmhTZW96UFFGR3lFeExrRFJSQSt4L0U5Ymh5SWcyOA==",
	};
	await call("POST", "/api/auth/register", undefined, { name: "Taken", password: "something1" });
	const user = (id: number, username: string, email: string | null, p: { salt: string | null; hash: string | null }) =>
		({ id, username, email, ...p, created: 1000 });
	const data = {
		users: [
			user(7, "oldasha", "asha@old.test", pass),
			user(9, "taken", null, pass),
			user(11, "discordian", null, { salt: null, hash: null }),
		],
		rooms: [
			{ name: "Movie-Night", title: "Movies", visibility: "private", mode: "dj", owner: 7, admins: [9], mods: null, trusted: null },
			{ name: "orphan", title: "", visibility: "public", mode: "manual", owner: null, admins: null, mods: null, trusted: null },
		],
		uploads: [
			{ id: video, name: "holiday.mp4", ext: "mp4", size: 9, owner: 7, created: 2000 },
			{ id: "1f8fad5b-d9cb-469f-a165-70867728950e", name: "lost.mp4", ext: "mp4", size: 9, owner: 7, created: 2000 },
		],
	};
	const first = await importOld(data, old);
	assert.deepEqual([first.users, first.rooms, first.uploads], [3, 1, 1]);
	const again = await importOld(data, old);
	assert.deepEqual([again.users, again.rooms, again.uploads], [0, 0, 0]);

	const login = (name: string, password: string) => call("POST", "/api/auth/login", undefined, { login: name, password });
	assert.equal((await login("oldasha", "wrong password")).status, 401);
	assert.equal((await login("discordian", "old password 1")).status, 401);
	const t = (await login("asha@old.test", "old password 1")).body.token;
	assert.ok(t);
	assert.equal((await login("oldasha", "old password 1")).status, 200, "still works after the format was replaced");
	// Straight to the function: the limit on sign-ins per minute is used up by now.
	const { login: signIn } = await import("../src/auth.ts");
	assert.ok(await signIn({ login: "taken2", password: "old password 1" }), "renamed because the name was in use");

	const rooms = (await call("GET", "/api/rooms/mine", t)).body;
	assert.equal(rooms[0].id, "movie-night");
	const c = new Client(t, "movie-night");
	const { room } = (await c.take("welcome")) as any;
	assert.equal(room.mode, "repeat");
	assert.equal(room.visibility, "unlisted");
	c.ws.close();

	const lib = (await call("GET", "/api/uploads", t)).body;
	assert.equal(lib[0].name, "holiday.mp4");
	assert.equal(await (await fetch(`${base}/media/${video}.mp4`)).text(), "old video");
	const r = await fetch(`${base}/room/Movie-Night`, { redirect: "manual" });
	assert.equal(r.headers.get("location"), "/r/movie-night");
});

test("chat: replies, typing, and messages survive a restart", async () => {
	const { flush } = await import("../src/hub.ts");
	const { db } = await import("../src/db.ts");
	const ta = await guest("A");
	const id = await newRoom(ta);
	const a = new Client(ta, id);
	await a.take("welcome");
	const b = new Client(await guest("B"), id);
	const wb = await b.take("welcome");
	b.send({ t: "typing" });
	assert.equal((await a.take("typing")).name, "B");
	b.send({ t: "chat", text: "which film?" });
	const { line } = await a.take("chat", m => m.line.uid === wb.uid);
	a.send({ t: "chat", text: "the new one", reply: line.id });
	assert.deepEqual((await b.take("chat", m => m.line.text === "the new one")).line.reply, { name: "B", text: "which film?" });
	a.send({ t: "chat", text: "lost", reply: "unknown" });
	assert.equal((await b.take("chat", m => m.line.text === "lost")).line.reply, undefined);
	flush();
	const saved = () => db.prepare("SELECT lines FROM chats WHERE room = ?").get(id) as { lines: string } | undefined;
	assert.deepEqual(JSON.parse(saved()!.lines).map((l: any) => l.text), ["which film?", "the new one", "lost"]);
	assert.equal((await call("DELETE", `/api/rooms/${id}`, ta)).status, 200);
	assert.equal(saved(), undefined, "chat is deleted with its room");
});

test("ready check over the wire", async () => {
	const ta = await guest("A");
	const id = await newRoom(ta);
	const a = new Client(ta, id);
	const wa = await a.take("welcome");
	const b = new Client(await guest("B"), id);
	const wb = await b.take("welcome");
	a.send({ t: "add", items: [yt] });
	await b.take("room", m => m.room.play.playing);
	b.send({ t: "ready", act: "ask" });
	const asked = await a.take("room", m => !!m.room.ready);
	assert.deepEqual([asked.room.ready?.by, asked.room.ready?.uids, asked.room.play.playing], ["B", [wb.uid], false]);
	a.send({ t: "ready", act: "yes" });
	const go = await b.take("room", m => !!m.room.ready?.at);
	assert.deepEqual(go.room.ready?.uids, [wb.uid, wa.uid]);
	a.send({ t: "ready", act: "cancel" });
	await b.take("room", m => !m.room.ready && !m.room.play.playing);
	a.ws.close();
	b.ws.close();
});

test("email for resets needs the password", async () => {
	const { changeEmail, startReset } = await import("../src/auth.ts");
	const { register } = await import("../src/auth.ts");
	const s = findSession(await register({ name: "Mailer", password: "password1" }))!;
	assert.equal(startReset("m@x.test"), null);
	await assert.rejects(changeEmail(s, "wrong", "m@x.test"), /password is wrong/);
	await assert.rejects(changeEmail(s, "password1", "nonsense"), /looks wrong/);
	await changeEmail(s, "password1", "m@x.test");
	assert.equal(startReset("m@x.test")?.to, "m@x.test");
});

async function put(t: string, name: string, file: string) {
	const data = fs.readFileSync(file);
	const { id } = await startUpload(findSession(t)!, { name, size: data.length });
	let r = await call("PUT", `/api/uploads/${id}?offset=0`, t, data, "application/octet-stream");
	for (let i = 0; i < 300 && r.status === 200 && !r.body.upload; i++) {
		await new Promise(f => setTimeout(f, 100));
		r = await call("GET", `/api/uploads/${id}`, t);
	}
	assert.equal(r.status, 200, r.body?.error);
	// The first part can be watched early; wait for all of it.
	for (let i = 0; i < 300 && (await call("GET", `/api/uploads/${id}`, t)).body.converting !== undefined; i++) await new Promise(f => setTimeout(f, 100));
	return { id, upload: r.body.upload };
}

test("several languages and a picture", { skip: noFfmpeg, timeout: 120_000 }, async () => {
	const t = await guest("L");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-sounds-"));
	const media = path.join(process.env.DATA_DIR!, "media");
	const src = path.join(dir, "two.mkv");
	ff(["-f", "lavfi", "-i", "testsrc=s=322x180:r=12:d=8", "-f", "lavfi", "-i", "sine=300:d=8", "-f", "lavfi", "-i", "sine=900:d=8",
		"-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast", "-g", "24", "-pix_fmt", "yuv420p", "-c:a:0", "ac3", "-c:a:1", "aac",
		"-metadata:s:a:0", "language=hin", "-metadata:s:a:1", "language=eng", "-disposition:a:0", "0", "-disposition:a:1", "default", src]);
	const mp4 = path.join(dir, "two.mp4");
	ff(["-i", src, "-map", "0", "-c", "copy", mp4]);
	for (const [name, file] of [["two.mkv", src], ["two.mp4", mp4]]) {
		const { id, upload } = await put(t, name, file);
		assert.ok(upload.url.endsWith(`/media/${id}.m3u8`), name);
		const list = await (await fetch(`${base}/media/${id}.m3u8`)).text();
		// The file says that English is the main sound.
		assert.match(list, /NAME="English",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="eng",URI="[0-9a-f]+_1\.m3u8"/, name);
		assert.match(list, /NAME="Hindi",DEFAULT=NO,AUTOSELECT=YES,LANGUAGE="hin",URI="[0-9a-f]+_2\.m3u8"/, name);
		assert.match(list, /RESOLUTION=322x180,CODECS="avc1\.42c0[0-9a-f]{2},mp4a\.40\.2"/);
		for (const n of [0, 1, 2]) {
			assert.match(await (await fetch(`${base}/media/${id}_${n}.m3u8`)).text(), /#EXT-X-ENDLIST/);
			const codec = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path.join(media, `${id}_${n}.m4s`)]).toString().trim();
			assert.equal(codec, n ? "aac" : "h264");
		}
		const pic = await fetch(`${base}/media/${id}.jpg`);
		assert.equal(pic.headers.get("content-type"), "image/jpeg");
		assert.ok(upload.thumb.endsWith(`/media/${id}.jpg`));
		const size = fs.readdirSync(media).filter(f => f.startsWith(id) && f.endsWith(".m4s")).reduce((n, f) => n + fs.statSync(path.join(media, f)).size, 0);
		assert.equal((await call("GET", `/api/uploads/${id}`, t)).body.upload.size, size);
		assert.equal((await call("DELETE", `/api/uploads/${id}`, t)).status, 200);
		assert.deepEqual(fs.readdirSync(media).filter(f => f.startsWith(id)), [], "nothing is left behind");
	}
	// A plain MP4 stays as it is, and gets a picture too. The queue shows it even when the app does not send it.
	const plain = path.join(dir, "plain.mp4");
	ff(["-i", src, "-map", "0:v", "-c", "copy", plain]);
	const { id, upload } = await put(t, "plain.mp4", plain);
	assert.ok(upload.url.endsWith(".mp4") && upload.thumb);
	const room = await newRoom(t);
	const c = new Client(t, room);
	await c.take("welcome");
	c.send({ t: "add", items: [{ kind: "file", ref: upload.url, title: "x" }] });
	assert.equal((await c.take("room", m => !!m.room.current)).room.current?.thumb, upload.thumb);
	c.ws.close();
	// Videos from before there were pictures.
	const { db } = await import("../src/db.ts");
	const { missingThumbs } = await import("../src/uploads.ts");
	db.prepare("UPDATE uploads SET thumb = 0 WHERE id = ?").run(id);
	fs.rmSync(path.join(media, `${id}.jpg`));
	await missingThumbs();
	assert.ok(fs.existsSync(path.join(media, `${id}.jpg`)));
});

// Made directly, because one address may only create a few guests per minute.
const uidOf = async (t: string) => (await call("GET", "/api/me", t)).body.uid as string;

test("private rooms: nobody gets in without a yes", async () => {
	const t = newGuest("Owner");
	const id = await newRoom(t, { visibility: "private", title: "Family" });
	const own = new Client(t, id);
	const w = await own.take("welcome");
	assert.ok(!/"(allowed|invites)"/.test(JSON.stringify(w)), "the list is not part of the room state");
	assert.ok(!(await call("GET", "/api/rooms")).body.some((r: any) => r.id === id));

	// An old app that cannot wait gets a clear answer, and nothing about the room.
	const old = await new Client(newGuest("Old"), id).take("error");
	assert.equal(old.code, "kicked");
	assert.ok(!old.message.includes("Family"));

	const tb = newGuest("Bina");
	const ub = await uidOf(tb);
	const b = new Client(tb, id, undefined, { knock: true });
	await b.take("waiting");
	assert.ok(!JSON.stringify(b.seen).includes("Family"));
	const door = await own.take("door", m => m.waiting.length === 1);
	assert.deepEqual(door.waiting, [{ uid: ub, name: "Bina", account: false }]);
	// Talking from outside does nothing, not even letting oneself in.
	b.send({ t: "letIn", uid: ub, ok: true });
	b.send({ t: "chat", text: "let me in" });
	own.send({ t: "letIn", uid: ub, ok: true });
	const wb = await b.take("welcome");
	assert.ok(!wb.chat.some(c => c.text === "let me in"));
	assert.ok(!b.seen.some(m => m.t === "door"), "guests do not see the list");
	b.send({ t: "invite" });
	assert.equal((await b.take("error")).code, "forbidden");
	b.send({ t: "letIn", uid: "x", ok: true });
	assert.equal((await b.take("error")).code, "forbidden");
	// Coming back needs no second yes.
	b.ws.close();
	const again = new Client(tb, id, undefined, { knock: true });
	await again.take("welcome");

	const no = new Client(newGuest("Eve"), id, undefined, { knock: true });
	const eve = (await own.take("door", m => m.waiting.some(x => x.name === "Eve"))).waiting[0].uid;
	own.send({ t: "letIn", uid: eve, ok: false });
	assert.equal((await no.take("error")).message, "You were not let in.");

	// Off the list means out, at once, and also the next time.
	own.send({ t: "forget", uid: ub });
	assert.equal((await again.take("error")).code, "kicked");
	await new Client(tb, id, undefined, { knock: true }).take("waiting");
	own.ws.close();
});

test("invites work for one person", async () => {
	const t = newGuest("Owner");
	const id = await newRoom(t, { visibility: "private" });
	const own = new Client(t, id);
	await own.take("welcome");
	own.send({ t: "invite" });
	const { code } = await own.take("invite");
	assert.ok(code.length >= 20);
	const tb = newGuest("Bina");
	await new Client(tb, id, undefined, { invite: code }).take("welcome");
	// Bina opens the same link again: fine. Somebody else with it has to knock.
	await new Client(tb, id, undefined, { knock: true, invite: code }).take("welcome");
	await new Client(newGuest("Eve"), id, undefined, { knock: true, invite: code }).take("waiting");
	await new Client(newGuest("Eve2"), id, undefined, { knock: true, invite: "x".repeat(22) }).take("waiting");
	own.send({ t: "invite" });
	const second = (await own.take("invite")).code;
	own.send({ t: "cancelInvites" });
	await own.take("door", m => m.invites === 0 && m.allowed.length === 1);
	await new Client(newGuest("Late"), id, undefined, { knock: true, invite: second }).take("waiting");
	own.ws.close();
});

test("closing the door keeps those inside, opening it lets everyone in", async () => {
	const t = newGuest("Owner");
	const id = await newRoom(t, { password: "open" });
	const own = new Client(t, id);
	await own.take("welcome");
	const tb = newGuest("Bina");
	const b = new Client(tb, id, "open");
	await b.take("welcome");
	own.send({ t: "settings", patch: { visibility: "private" } });
	await own.take("door", m => m.allowed.some(x => x.name === "Bina"));
	b.ws.close();
	await new Client(tb, id, "open", { knock: true }).take("welcome");
	// Being let in does not replace the password.
	const c = new Client(newGuest("Chad"), id, undefined, { knock: true });
	await c.take("waiting");
	own.send({ t: "settings", patch: { visibility: "unlisted" } });
	assert.equal((await c.take("error")).code, "password");
	own.ws.close();
});

test("saved rooms belong to one person", async () => {
	const t = await register({ name: "Keeper", password: "password1" });
	const id = "sundays";
	createRoom(blankRoom(id, await uidOf(t), "Sundays", "unlisted", false));
	const own = new Client(t, id);
	await own.take("welcome");
	const tb = newGuest("Bina");
	const save = (tok: string) => call("PUT", `/api/rooms/${id}/saved`, tok);
	const list = async (tok: string) => (await call("GET", "/api/rooms/saved", tok)).body.map((r: any) => r.title);
	assert.equal((await save(tb)).status, 404, "not from outside");
	const b = new Client(tb, id);
	assert.equal((await b.take("welcome")).saved, false);
	assert.equal((await save(tb)).status, 400, "a temporary room");
	assert.equal((await save(t)).status, 200);
	assert.equal((await own.take("room", m => m.room.permanent)).room.permanent, true);
	assert.deepEqual((await call("GET", "/api/rooms/mine", t)).body.map((r: any) => r.title), ["Sundays"]);
	assert.equal((await save(tb)).status, 200);
	assert.deepEqual(await list(tb), ["Sundays"]);
	assert.deepEqual(await list(t), []);
	assert.deepEqual(await list(newGuest("Eve")), []);
	assert.equal((await call("GET", "/api/rooms/saved")).status, 401);
	// Whoever may not enter any more does not see what is playing there.
	own.send({ t: "settings", patch: { visibility: "private" } });
	const ub = await uidOf(tb);
	await own.take("door", m => m.allowed.some(x => x.uid === ub));
	assert.deepEqual(await list(tb), ["Sundays"]);
	own.send({ t: "forget", uid: ub });
	await b.take("error");
	assert.deepEqual(await list(tb), []);
	await call("DELETE", `/api/rooms/${id}`, t);
	own.ws.close();
});

test("a guest who signs in keeps rooms, places on lists and uploads", async () => {
	const g = newGuest("Traveller");
	const old = await uidOf(g);
	const host = await register({ name: "Hostess", password: "password1" });
	createRoom(blankRoom("claimed", old, "Mine", "unlisted", false));
	const door = { ...blankRoom("claimed-door", await uidOf(host), "Private", "private", true), allowed: { [old]: "Traveller" } };
	createRoom(door);
	const session = findSession(g)!;
	const { id } = await startUpload(session, { name: "half.mp4", size: 5000 });

	// The tests before used up what one address may do, so this comes from another one.
	const auth = (path: string, token: string, body: object) =>
		app.inject({ method: "POST", url: `/api/auth/${path}`, remoteAddress: "203.0.113.9", headers: { authorization: `Bearer ${token}` }, payload: body });
	const r = await auth("register", g, { name: "Settled", password: "password1" });
	assert.equal(r.statusCode, 200);
	const t = r.json().token as string;
	assert.equal(findSession(g), null, "the guest token is used up");
	const c = new Client(t, "claimed");
	const w = await c.take("welcome");
	assert.equal(w.members[0].role, 4);
	await new Client(t, "claimed-door").take("welcome");
	assert.equal((await call("GET", `/api/uploads/${id}`, t)).status, 200);

	// Somebody else's guest token is needed to get at their things: an account token takes nothing.
	const thief = await register({ name: "Thief", password: "password1" });
	assert.equal((await auth("login", t, { login: "Thief", password: "password1" })).statusCode, 200);
	assert.equal((await call("GET", `/api/uploads/${id}`, thief)).status, 404);
	assert.equal((await call("GET", `/api/uploads/${id}`, t)).status, 200);
});

test("DJ mode, start times, editing the queue, description and skip choices", async () => {
	const t = newGuest("Dj");
	createRoom(blankRoom("dj-room", await uidOf(t), "Dj", "unlisted", false));
	const c = new Client(t, "dj-room");
	await c.take("welcome");
	const v = (x: string, start?: number) => ({ kind: "file" as const, ref: `https://example.com/${x}.mp4`, title: x, duration: 100, start });
	c.send({ t: "add", items: [v("a", 30), v("b")] });
	const { room } = await c.take("room", m => m.room.queue.length === 1);
	assert.equal(room.current!.title, "a");
	assert.ok(room.play.pos >= 30 && room.play.pos < 32);
	c.send({ t: "settings", patch: { mode: "dj", about: "Music  all day", skipKinds: ["intro", "bogus" as any] } });
	const s = (await c.take("room", m => m.room.mode === "dj")).room;
	assert.deepEqual([s.about, s.skipKinds], ["Music  all day", ["intro"]]);
	c.send({ t: "edit", id: s.queue[0].id, start: 12 });
	await c.take("room", m => m.room.queue[0]?.start === 12);
	c.send({ t: "edit", id: s.queue[0].id, subs: "https://evil.example/x.vtt" });
	await c.take("error");
	c.send({ t: "skip" });
	const next = (await c.take("room", m => m.room.current?.title === "b")).room;
	assert.deepEqual(next.queue.map(q => q.title), ["a"], "nothing leaves the queue");
	assert.ok(next.play.pos >= 12);
});
