import { HttpError } from "./errors.ts";

interface Bucket {
	tokens: number;
	at: number;
	full: number;
}
const buckets = new Map<string, Bucket>();

/** Token bucket: `burst` actions at once, refilled at `perMinute`. */
export function allow(key: string, burst: number, perMinute: number, now = Date.now()): boolean {
	const b = buckets.get(key) ?? { tokens: burst, at: now, full: 0 };
	b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 60_000) * perMinute);
	b.at = now;
	b.full = now + ((burst - b.tokens + 1) / perMinute) * 60_000;
	buckets.set(key, b);
	if (b.tokens < 1) return false;
	b.tokens -= 1;
	return true;
}

export function limit(key: string, burst: number, perMinute: number): void {
	if (!allow(key, burst, perMinute)) throw new HttpError(429, "Too many requests. Please wait a moment.");
}

setInterval(() => {
	const now = Date.now();
	for (const [k, b] of buckets) if (b.full < now) buckets.delete(k);
}, 60_000).unref();
