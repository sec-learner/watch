// Brings accounts, permanent rooms and saved videos over from the previous site.
// Reads its data as JSON on stdin; the first argument is the folder with the old videos.
// Safe to run again: whatever is already here is left alone. See docs/SETUP.md.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cleanText, unusablePassword } from "./auth.ts";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { blankRoom } from "./room.ts";
import type { QueueMode, Role } from "../../shared/protocol.ts";

export interface OldData {
	users: { id: number; username: string; email: string | null; salt: string | null; hash: string | null; created: number }[] | null;
	rooms: {
		name: string; title: string | null; visibility: string; mode: string; owner: number | null;
		admins: number[] | null; mods: number[] | null; trusted: number[] | null;
	}[] | null;
	uploads: { id: string; name: string; ext: string; size: number; owner: number; created: number }[] | null;
}

const MODES: Record<string, QueueMode> = { manual: "queue", vote: "vote", loop: "loop", dj: "repeat" };
const has = (sql: string, v: string) => db.prepare(sql).get(v) !== undefined;

/** Old format: argon2 over the salt followed by the password. It is replaced at the first sign-in. */
function oldPassword(salt: string, hash: string): string {
	const text = Buffer.from(hash, "base64").toString().replace(/\0+$/, "");
	return `argon2:${salt}:${text}`;
}

export async function importOld(data: OldData, videos: string) {
	const done = { users: 0, rooms: 0, uploads: 0, notes: [] as string[] };
	const nobody = await unusablePassword();

	db.exec("BEGIN IMMEDIATE");
	try {
		const ids = new Map<number, number>();
		for (const r of db.prepare("SELECT * FROM imported").all() as { old_id: number; user_id: number }[])
			ids.set(r.old_id, r.user_id);

		for (const u of data.users ?? []) {
			if (ids.has(u.id)) continue;
			const wanted = cleanText(u.username, 30).replaceAll("@", "_").padEnd(2, "_");
			let name = wanted;
			for (let n = 2; has("SELECT 1 FROM users WHERE name = ?", name); n++) name = `${wanted.slice(0, 26)}${n}`;
			if (name !== u.username) done.notes.push(`Account "${u.username}" is now called "${name}".`);
			let email = u.email?.trim() || null;
			if (email && has("SELECT 1 FROM users WHERE email = ?", email)) {
				done.notes.push(`Account "${name}": its email address is already used by another account, so it was left out.`);
				email = null;
			}
			if (!u.salt || !u.hash) done.notes.push(`Account "${name}" never had a password (Discord sign-in). It needs a password reset by email.`);
			const pass = u.salt && u.hash ? oldPassword(u.salt, u.hash) : nobody;
			const r = db.prepare("INSERT INTO users (name, email, pass, created) VALUES (?, ?, ?, ?)").run(name, email, pass, u.created);
			ids.set(u.id, Number(r.lastInsertRowid));
			db.prepare("INSERT INTO imported (old_id, user_id) VALUES (?, ?)").run(u.id, r.lastInsertRowid);
			done.users++;
		}

		for (const o of data.rooms ?? []) {
			const id = o.name.toLowerCase();
			const owner = o.owner === null ? undefined : ids.get(o.owner);
			if (!owner) {
				done.notes.push(`Room "${o.name}" has no owner and was left out.`);
				continue;
			}
			if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(id)) {
				done.notes.push(`Room "${o.name}" has a name that is not allowed here and was left out.`);
				continue;
			}
			if (has("SELECT 1 FROM rooms WHERE id = ?", id)) continue;
			const room = blankRoom(id, `u${owner}`, cleanText(o.title, 60) || o.name, o.visibility === "public" ? "public" : "unlisted", true);
			room.mode = MODES[o.mode] ?? "queue";
			for (const [list, role] of [[o.trusted, 2], [o.mods, 3], [o.admins, 3]] as [number[] | null, Role][])
				for (const old of list ?? []) {
					const uid = ids.get(old);
					if (uid && uid !== owner) room.roles[`u${uid}`] = role;
				}
			db.prepare("INSERT INTO rooms (id, owner, permanent, data, updated) VALUES (?, ?, 1, ?, ?)").run(id, room.owner, JSON.stringify(room), Date.now());
			done.rooms++;
		}

		for (const v of data.uploads ?? []) {
			const uid = ids.get(v.owner);
			if (!uid || !/^[0-9a-f-]{36}$/.test(v.id) || !/^[a-z0-9]{2,4}$/.test(v.ext)) continue;
			if (has("SELECT 1 FROM uploads WHERE id = ?", v.id)) continue;
			const from = path.join(videos, `${v.id}.${v.ext}`);
			if (!fs.existsSync(from)) {
				done.notes.push(`Video "${v.name}" is missing on the disk and was left out.`);
				continue;
			}
			const to = path.join(config.mediaDir, path.basename(from));
			fs.copyFileSync(from, `${to}.part`);
			fs.renameSync(`${to}.part`, to);
			db.prepare("INSERT INTO uploads (id, uid, name, ext, size, done, created) VALUES (?, ?, ?, ?, ?, 1, ?)")
				.run(v.id, `u${uid}`, cleanText(v.name, 150) || path.basename(from), v.ext, fs.statSync(to).size, v.created);
			done.uploads++;
		}
		db.exec("COMMIT");
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
	return done;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
	const text = fs.readFileSync(0, "utf8").trim();
	if (!text) throw new Error("No data arrived. Check the command before the | sign.");
	const { notes, ...n } = await importOld(JSON.parse(text), process.argv[2] ?? "/old");
	for (const note of notes) console.log(`- ${note}`);
	console.log(`Brought over ${n.users} accounts, ${n.rooms} rooms and ${n.uploads} videos.`);
}
