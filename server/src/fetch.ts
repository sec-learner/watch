import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { HttpError } from "./errors.ts";

const blocked = new net.BlockList();
for (const [ip, bits] of [
	["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
	["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
	["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(ip, bits, "ipv4");

const publicV6 = new net.BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const badV6 = new net.BlockList();
for (const [ip, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const)
	badV6.addSubnet(ip, bits, "ipv6");

/** True for addresses on the open internet. Everything else could be our own network. */
export function isPublicIp(ip: string): boolean {
	if (net.isIPv4(ip)) return !blocked.check(ip, "ipv4");
	if (net.isIPv6(ip)) return publicV6.check(ip, "ipv6") && !badV6.check(ip, "ipv6");
	return false;
}

// The check runs on the address actually connected to, so a DNS answer cannot change in between.
const safeLookup: net.LookupFunction = (host, opts, cb) => {
	dns.lookup(host, { ...opts, all: true }, (err, list) => {
		const ok = (list ?? []).filter(a => isPublicIp(a.address));
		if (err || !ok.length) {
			cb(err ?? new Error("address not allowed"), "", 4);
			return;
		}
		if (opts.all) cb(null, ok);
		else cb(null, ok[0].address, ok[0].family);
	});
};

export interface Fetched {
	status: number;
	type: string;
	url: string;
	/** File name the site gives for a download. */
	name?: string;
	body: string;
}

export function fileName(disposition: string): string | undefined {
	const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
	try {
		if (star) return decodeURIComponent(star);
	} catch {}
	return /filename="([^"]+)"/i.exec(disposition)?.[1];
}

/** Fetches an address a visitor gave us, without letting it reach our internal network. */
export async function safeFetch(url: string, method: "GET" | "HEAD" = "GET", hops = 3): Promise<Fetched> {
	const u = new URL(url);
	const host = u.hostname.replace(/^\[|\]$/g, "");
	if (u.protocol !== "https:" || (net.isIP(host) && !isPublicIp(host)))
		throw new HttpError(400, "Only public https:// links can be added.");
	const res = await new Promise<Fetched & { location?: string }>((resolve, reject) => {
		const req = https.request(
			u,
			{ method, lookup: safeLookup, headers: { accept: "*/*" }, signal: AbortSignal.timeout(8000) },
			r => {
				const chunks: Buffer[] = [];
				let size = 0;
				r.on("data", (c: Buffer) => {
					size += c.length;
					if (size > 2_000_000) req.destroy(new Error("response too large"));
					else chunks.push(c);
				});
				r.on("error", reject);
				r.on("end", () =>
					resolve({
						status: r.statusCode ?? 0,
						type: String(r.headers["content-type"] ?? "").toLowerCase(),
						url,
						name: fileName(String(r.headers["content-disposition"] ?? "")),
						location: r.headers.location,
						body: Buffer.concat(chunks).toString("utf8"),
					}),
				);
			},
		);
		req.on("error", reject);
		req.end();
	});
	if (res.status >= 300 && res.status < 400 && res.location) {
		if (!hops) throw new Error("too many redirects");
		return safeFetch(new URL(res.location, u).href, method, hops - 1);
	}
	return res;
}
