import fs from "node:fs";
import path from "node:path";
import { backup } from "node:sqlite";
import { config } from "./config.ts";
import { db } from "./db.ts";

// Accounts, rooms and chat, once a day. Videos are far too large for this.

const KEEP = 7;
const NAME = /^watch-\d{4}-\d\d-\d\d\.db$/;
let busy = false;

/** Makes today's copy unless it is there already. Safe while the app is running. */
export async function dailyBackup(now = new Date()): Promise<string | null> {
	const dir = config.backupDir;
	const file = path.join(dir, `watch-${now.toISOString().slice(0, 10)}.db`);
	if (busy || fs.existsSync(file)) return null;
	busy = true;
	try {
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		// Under another name first, so that a half written copy is never taken for a good one.
		const part = `${file}.part`;
		fs.rmSync(part, { force: true });
		await backup(db, part);
		fs.chmodSync(part, 0o600);
		fs.renameSync(part, file);
		const old = fs.readdirSync(dir).filter(f => NAME.test(f)).sort().slice(0, -KEEP);
		for (const f of old) fs.rmSync(path.join(dir, f));
		return file;
	} finally {
		busy = false;
	}
}
