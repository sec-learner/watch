import crypto from "node:crypto";
import { promisify } from "node:util";
import { argon2Verify } from "hash-wasm";
import type { Me } from "../../shared/protocol.ts";
import { db } from "./db.ts";
import { HttpError } from "./errors.ts";

const scrypt = promisify(crypto.scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const token = () => crypto.randomBytes(32).toString("base64url");

const DAY = 86_400_000;
const GUEST_TTL = 30 * DAY;
const USER_TTL = 180 * DAY;

export interface Session {
	hash: string;
	uid: string;
	user_id: number | null;
	name: string;
	seen: number;
}
interface User {
	id: number;
	name: string;
	email: string | null;
	pass: string;
}

const q = {
	session: db.prepare("SELECT * FROM sessions WHERE hash = ?"),
	touch: db.prepare("UPDATE sessions SET seen = ? WHERE hash = ?"),
	insert: db.prepare("INSERT INTO sessions (hash, uid, user_id, name, seen) VALUES (?, ?, ?, ?, ?)"),
	drop: db.prepare("DELETE FROM sessions WHERE hash = ?"),
	dropUser: db.prepare("DELETE FROM sessions WHERE user_id = ?"),
	purge: db.prepare("DELETE FROM sessions WHERE (user_id IS NULL AND seen < ?) OR seen < ?"),
	rename: db.prepare("UPDATE sessions SET name = ? WHERE uid = ?"),
	userById: db.prepare("SELECT * FROM users WHERE id = ?"),
	userByLogin: db.prepare("SELECT * FROM users WHERE name = ? OR email = ?"),
	newUser: db.prepare("INSERT INTO users (name, email, pass, created) VALUES (?, ?, ?, ?)"),
	setPass: db.prepare("UPDATE users SET pass = ? WHERE id = ?"),
	setEmail: db.prepare("UPDATE users SET email = ? WHERE id = ?"),
	setName: db.prepare("UPDATE users SET name = ? WHERE id = ?"),
	newReset: db.prepare("INSERT INTO resets (hash, user_id, expires) VALUES (?, ?, ?)"),
	reset: db.prepare("SELECT * FROM resets WHERE hash = ? AND expires > ?"),
	dropResets: db.prepare("DELETE FROM resets WHERE user_id = ? OR expires < ?"),
};

async function hashPassword(password: string): Promise<string> {
	const salt = crypto.randomBytes(16);
	return `${salt.toString("base64")}:${(await scrypt(password, salt, 32)).toString("base64")}`;
}

/** Accounts from the previous site keep its format until they sign in once. */
let turn: Promise<unknown> = Promise.resolve();
function checkOldPassword(password: string, stored: string): Promise<boolean> {
	const [, salt, hash] = stored.split(":");
	// Each check needs 64 MB of memory, so they run one after another.
	const result = turn.then(() =>
		argon2Verify({ password: Buffer.concat([Buffer.from(salt, "base64"), Buffer.from(password)]), hash }),
	);
	turn = result.catch(() => {});
	return result;
}

async function checkPassword(password: string, stored: string): Promise<boolean> {
	if (stored.startsWith("argon2:")) return checkOldPassword(password, stored);
	const [salt, key] = stored.split(":").map(s => Buffer.from(s, "base64"));
	return crypto.timingSafeEqual(await scrypt(password, salt, 32), key);
}
/** A password that nobody knows, for accounts that have none. */
export const unusablePassword = (): Promise<string> => hashPassword(token());
const DUMMY = await unusablePassword();

/** Trims and removes control and direction-override characters. */
export function cleanText(v: unknown, max: number): string {
	return String(v ?? "")
		.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
		.trim()
		.slice(0, max);
}

function validName(v: unknown): string {
	const name = cleanText(v, 30);
	if (name.length < 2) throw new HttpError(400, "Name must have at least 2 characters.");
	return name;
}
function validPassword(v: unknown): string {
	if (typeof v !== "string" || v.length < 8 || v.length > 200)
		throw new HttpError(400, "Password must have at least 8 characters.");
	return v;
}

export function findSession(tok: string | undefined): Session | null {
	if (!tok) return null;
	const s = q.session.get(sha(tok)) as unknown as Session | undefined;
	if (!s) return null;
	const now = Date.now();
	if (now - s.seen > (s.user_id ? USER_TTL : GUEST_TTL)) return null;
	if (now - s.seen > DAY) q.touch.run(now, s.hash);
	return s;
}

export function newGuest(name?: unknown): string {
	const t = token();
	const display = cleanText(name, 30) || `Guest ${crypto.randomInt(1000, 9999)}`;
	q.insert.run(sha(t), `g${crypto.randomBytes(8).toString("hex")}`, null, display, Date.now());
	return t;
}

function newUserSession(u: Pick<User, "id" | "name">): string {
	const t = token();
	q.insert.run(sha(t), `u${u.id}`, u.id, u.name, Date.now());
	return t;
}

export function describe(s: Session): Me {
	if (!s.user_id) return { uid: s.uid, name: s.name, account: false };
	const u = q.userById.get(s.user_id) as unknown as User;
	return { uid: s.uid, name: u.name, account: true, email: u.email ?? undefined };
}

function isUnique(e: unknown): boolean {
	return e instanceof Error && e.message.includes("UNIQUE");
}

function validEmail(v: unknown): string | null {
	const email = cleanText(v, 200) || null;
	if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, "That email address looks wrong.");
	return email;
}

export async function register(body: { name?: unknown; email?: unknown; password?: unknown }): Promise<string> {
	const name = validName(body.name);
	if (name.includes("@")) throw new HttpError(400, "Name cannot contain @.");
	const email = validEmail(body.email);
	const pass = await hashPassword(validPassword(body.password));
	try {
		const r = q.newUser.run(name, email, pass, Date.now());
		return newUserSession({ id: Number(r.lastInsertRowid), name });
	} catch (e) {
		if (isUnique(e)) throw new HttpError(409, "That name or email is already taken.");
		throw e;
	}
}

export async function login(body: { login?: unknown; password?: unknown }): Promise<string> {
	const id = cleanText(body.login, 200);
	const u = q.userByLogin.get(id, id) as unknown as User | undefined;
	// Always hash, so timing does not reveal whether the account exists.
	const password = String(body.password ?? "").slice(0, 200);
	const ok = await checkPassword(password, u?.pass ?? DUMMY);
	if (!u || !ok) throw new HttpError(401, "Wrong name or password.");
	if (u.pass.startsWith("argon2:")) q.setPass.run(await hashPassword(password), u.id);
	return newUserSession(u);
}

export function logout(s: Session): void {
	q.drop.run(s.hash);
}

export function rename(s: Session, name: unknown): void {
	const n = validName(name);
	try {
		if (s.user_id) {
			if (n.includes("@")) throw new HttpError(400, "Name cannot contain @.");
			q.setName.run(n, s.user_id);
		}
	} catch (e) {
		if (isUnique(e)) throw new HttpError(409, "That name is already taken.");
		throw e;
	}
	q.rename.run(n, s.uid);
}

/** Changes the password and signs out every device. Returns a fresh token for this one. */
export async function changePassword(s: Session, current: unknown, next: unknown): Promise<string> {
	if (!s.user_id) throw new HttpError(401, "Sign in first.");
	const u = q.userById.get(s.user_id) as unknown as User;
	const pass = validPassword(next);
	if (!(await checkPassword(String(current ?? "").slice(0, 200), u.pass)))
		throw new HttpError(401, "Current password is wrong.");
	q.setPass.run(await hashPassword(pass), u.id);
	q.dropUser.run(u.id);
	return newUserSession(u);
}

/** Whoever controls the email can take over the account, so this needs the password. */
export async function changeEmail(s: Session, current: unknown, next: unknown): Promise<void> {
	if (!s.user_id) throw new HttpError(401, "Sign in first.");
	const email = validEmail(next);
	const u = q.userById.get(s.user_id) as unknown as User;
	if (!(await checkPassword(String(current ?? "").slice(0, 200), u.pass)))
		throw new HttpError(401, "Current password is wrong.");
	try {
		q.setEmail.run(email, u.id);
	} catch (e) {
		if (isUnique(e)) throw new HttpError(409, "That email is already used by another account.");
		throw e;
	}
	// Links that were sent to the old address stop working.
	q.dropResets.run(u.id, Date.now());
}

export function startReset(email: unknown): { to: string; token: string } | null {
	const e = cleanText(email, 200);
	const u = e.includes("@") ? (q.userByLogin.get(e, e) as unknown as User | undefined) : undefined;
	if (!u?.email) return null;
	const t = token();
	q.dropResets.run(u.id, Date.now());
	q.newReset.run(sha(t), u.id, Date.now() + 3_600_000);
	return { to: u.email, token: t };
}

export async function finishReset(tok: unknown, password: unknown): Promise<string> {
	const pass = await hashPassword(validPassword(password));
	const r = q.reset.get(sha(String(tok ?? "")), Date.now()) as unknown as { user_id: number } | undefined;
	if (!r) throw new HttpError(400, "This reset link has expired. Request a new one.");
	q.setPass.run(pass, r.user_id);
	q.dropResets.run(r.user_id, Date.now());
	q.dropUser.run(r.user_id);
	return newUserSession(q.userById.get(r.user_id) as unknown as User);
}

export function purgeSessions(): void {
	const now = Date.now();
	q.purge.run(now - GUEST_TTL, now - USER_TTL);
}

export function hashRoomPassword(p: string): Promise<string> {
	return hashPassword(p);
}
export function checkRoomPassword(p: string, stored: string): Promise<boolean> {
	return checkPassword(p.slice(0, 200), stored);
}
