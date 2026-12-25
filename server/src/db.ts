import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.mediaDir, { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, "watch.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

// Append only: each entry runs once, in order.
const migrations = [
	`CREATE TABLE users (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		email TEXT UNIQUE COLLATE NOCASE,
		pass TEXT NOT NULL,
		created INTEGER NOT NULL
	);
	CREATE TABLE sessions (
		hash TEXT PRIMARY KEY,
		uid TEXT NOT NULL,
		user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		seen INTEGER NOT NULL
	);
	CREATE INDEX sessions_seen ON sessions(seen);
	CREATE TABLE resets (
		hash TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		expires INTEGER NOT NULL
	);
	CREATE TABLE rooms (
		id TEXT PRIMARY KEY,
		owner TEXT NOT NULL,
		permanent INTEGER NOT NULL,
		data TEXT NOT NULL,
		updated INTEGER NOT NULL
	);
	CREATE INDEX rooms_owner ON rooms(owner);
	CREATE TABLE uploads (
		id TEXT PRIMARY KEY,
		uid TEXT NOT NULL,
		name TEXT NOT NULL,
		ext TEXT NOT NULL,
		size INTEGER NOT NULL,
		done INTEGER NOT NULL DEFAULT 0,
		created INTEGER NOT NULL,
		expires INTEGER
	);
	CREATE INDEX uploads_uid ON uploads(uid);`,
	// Which accounts came from the previous site, so an import can be repeated.
	`CREATE TABLE imported (
		old_id INTEGER PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
	);`,
	// thumb: 0 not made yet, 1 there, 2 not possible.
	`ALTER TABLE uploads ADD COLUMN thumb INTEGER NOT NULL DEFAULT 0;
	CREATE TABLE chats (
		room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
		lines TEXT NOT NULL
	);`,
	// Rooms of other people that somebody wants to find again.
	`CREATE TABLE saved_rooms (
		uid TEXT NOT NULL,
		room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
		at INTEGER NOT NULL,
		PRIMARY KEY (uid, room)
	) WITHOUT ROWID;
	CREATE INDEX saved_rooms_room ON saved_rooms(room);`,
];

const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
for (let v = user_version; v < migrations.length; v++) {
	db.exec(`BEGIN; ${migrations[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
}
