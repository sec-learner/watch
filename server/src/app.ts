import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { WebSocketServer } from "ws";
import type { ServerInfo } from "../../shared/protocol.ts";
import * as auth from "./auth.ts";
import { config } from "./config.ts";
import { driveStream, driveTicket } from "./drive.ts";
import { HttpError } from "./errors.ts";
import * as hub from "./hub.ts";
import { limit } from "./limits.ts";
import { sendReset } from "./mail.ts";
import * as media from "./media.ts";
import { blankRoom, VISIBILITIES } from "./room.ts";
import { newestApp } from "./release.ts";
import * as uploads from "./uploads.ts";

const root = path.resolve(import.meta.dirname, "../..");
const bearer = (r: FastifyRequest) => r.headers.authorization?.match(/^Bearer (.+)$/)?.[1];

function who(r: FastifyRequest): auth.Session {
	const s = auth.findSession(bearer(r));
	if (!s) throw new HttpError(401, "Your session has expired.");
	return s;
}
const body = (r: FastifyRequest) => (r.body && typeof r.body === "object" ? (r.body as Record<string, unknown>) : {});

export async function buildApp(): Promise<FastifyInstance> {
	const app = Fastify({
		trustProxy: (_addr: string, hop: number) => hop < config.proxyHops,
		bodyLimit: 1_000_000,
		requestTimeout: 0,
	});

	app.setErrorHandler((e: any, req, reply) => {
		const code = e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
		if (code === 500) console.error(`${req.method} ${req.url.split("?")[0]} failed:`, e);
		const safe = e instanceof HttpError || (code < 500 && e.message);
		reply.code(code).send({ error: safe ? e.message : "Something went wrong on the server." });
	});

	app.addHook("onSend", async (req, reply) => {
		reply.header("x-content-type-options", "nosniff");
		reply.header("referrer-policy", "strict-origin-when-cross-origin");
		if (!req.url.startsWith("/media/")) reply.header("x-frame-options", "DENY");
		reply.header("permissions-policy", "camera=(self), microphone=(self), display-capture=(self)");
	});

	// Tokens travel in a header, never in cookies, so allowing every origin is safe here.
	// It is needed when uploads and media live on their own domain.
	app.addHook("onRequest", async (req, reply) => {
		if (!/^\/(api\/uploads|media)(\/|$)/.test(req.url)) return;
		reply.header("access-control-allow-origin", "*");
		if (req.method === "OPTIONS") {
			reply
				.header("access-control-allow-headers", "authorization, content-type")
				.header("access-control-allow-methods", "GET, POST, PUT, DELETE")
				.header("access-control-max-age", "86400")
				.code(204)
				.send();
			return reply;
		}
	});
	app.options("/api/uploads", async () => "");
	app.options("/api/uploads/*", async () => "");

	app.get("/healthz", async () => "ok");
	app.get("/metrics", async (req, reply) => {
		const given = Buffer.from(bearer(req) ?? "");
		const want = Buffer.from(config.metricsToken);
		if (!want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want))
			throw new HttpError(404, "Not found.");
		const s = hub.stats();
		reply.type("text/plain; version=0.0.4");
		return [
			`# TYPE watch_rooms gauge\nwatch_rooms ${s.rooms}`,
			`# TYPE watch_connections gauge\nwatch_connections ${s.connections}`,
			`# TYPE watch_call_participants gauge\nwatch_call_participants ${s.calls}`,
			`# TYPE process_resident_memory_bytes gauge\nprocess_resident_memory_bytes ${process.memoryUsage.rss()}\n`,
		].join("\n");
	});

	app.get("/.well-known/assetlinks.json", async () =>
		config.androidCert
			? [
					{
						relation: ["delegate_permission/common.handle_all_urls"],
						target: {
							namespace: "android_app",
							package_name: "com.equzex.watch",
							sha256_cert_fingerprints: [config.androidCert],
						},
					},
				]
			: [],
	);

	// Links to rooms on the previous site.
	app.get("/room/:id", async (req, reply) =>
		reply.redirect(`/r/${encodeURIComponent((req.params as { id: string }).id.toLowerCase())}`),
	);

	// ---- accounts ----
	/** What somebody made as a guest goes with them into the account. The guest token in the request proves who they were. */
	const claim = (req: FastifyRequest, token: string): string => {
		const was = auth.findSession(bearer(req));
		const now = auth.findSession(token);
		if (was && now && !was.user_id) {
			hub.claimRooms(was.uid, now.uid);
			uploads.claimUploads(was.uid, now.uid);
			auth.logout(was);
		}
		return token;
	};
	app.get(
		"/api/info",
		async (): Promise<ServerInfo> => ({
			search: config.youtubeKey !== "",
			mail: config.smtpUrl !== "",
			uploadBase: config.uploadBase,
			maxUpload: config.maxUpload,
			chunk: config.chunk,
			app: newestApp,
		}),
	);
	app.post("/api/session", async req => {
		limit(`session:${req.ip}`, 20, 10);
		return { token: auth.newGuest(body(req).name) };
	});
	app.get("/api/me", async req => auth.describe(who(req)));
	app.patch("/api/me", async req => {
		const s = who(req);
		limit(`rename:${s.uid}`, 5, 5);
		auth.rename(s, body(req).name);
		const me = auth.describe({ ...s, name: auth.cleanText(body(req).name, 30) });
		hub.renamed(s.uid, me.name);
		return me;
	});
	app.post("/api/auth/register", async req => {
		limit(`auth:${req.ip}`, 10, 5);
		return { token: claim(req, await auth.register(body(req))) };
	});
	app.post("/api/auth/login", async req => {
		limit(`auth:${req.ip}`, 10, 5);
		// Also per account, so that many addresses cannot guess one password.
		limit(`login:${String(body(req).login).toLowerCase().slice(0, 200)}`, 20, 5);
		return { token: claim(req, await auth.login(body(req))) };
	});
	app.post("/api/auth/logout", async req => {
		auth.logout(who(req));
		return {};
	});
	app.post("/api/auth/password", async req => {
		const s = who(req);
		limit(`auth:${req.ip}`, 10, 5);
		return { token: await auth.changePassword(s, body(req).current, body(req).password) };
	});
	app.post("/api/auth/email", async req => {
		const s = who(req);
		limit(`auth:${req.ip}`, 10, 5);
		await auth.changeEmail(s, body(req).current, body(req).email);
		return auth.describe(s);
	});
	app.post("/api/auth/forgot", async req => {
		limit(`forgot:${req.ip}`, 3, 0.2);
		if (!config.smtpUrl) throw new HttpError(503, "Password emails are not set up on this server.");
		const r = auth.startReset(body(req).email);
		// The answer is the same either way, so nobody can probe who has an account.
		if (r) sendReset(r.to, r.token).catch(e => console.error("reset mail failed:", e.message));
		return {};
	});
	app.post("/api/auth/reset", async req => {
		limit(`auth:${req.ip}`, 10, 5);
		return { token: await auth.finishReset(body(req).token, body(req).password) };
	});

	// ---- rooms ----
	app.get("/api/rooms", async () => hub.publicRooms());
	app.get("/api/rooms/mine", async req => hub.roomsOf(who(req).uid));
	app.post("/api/rooms", async req => {
		const s = who(req);
		limit(`room:${req.ip}`, 10, 3);
		const b = body(req);
		const permanent = b.permanent === true;
		if (permanent && !s.user_id) throw new HttpError(401, "Sign in to create a permanent room.");
		if (permanent && hub.roomsOf(s.uid).length >= hub.MAX_OWN) throw new HttpError(400, `You already have ${hub.MAX_OWN} rooms.`);
		const id = auth.cleanText(b.id, 32).toLowerCase() || crypto.randomBytes(5).toString("hex");
		if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(id))
			throw new HttpError(400, "Room links use 3 to 32 letters, numbers, - or _.");
		const title = auth.cleanText(b.title, 60) || `${s.name}'s room`;
		const room = blankRoom(id, s.uid, title, VISIBILITIES.find(v => v === b.visibility) ?? "unlisted", permanent);
		if (typeof b.password === "string" && b.password) room.pass = await auth.hashRoomPassword(b.password.slice(0, 200));
		hub.createRoom(room);
		return { id };
	});
	app.get("/api/rooms/saved", async req => hub.savedRooms(who(req).uid));
	app.put("/api/rooms/:id/saved", async req => {
		hub.saveRoom((req.params as { id: string }).id, who(req));
		return {};
	});
	app.delete("/api/rooms/:id/saved", async req => {
		hub.unsaveRoom((req.params as { id: string }).id, who(req).uid);
		return {};
	});
	app.delete("/api/rooms/:id", async req => {
		hub.deleteRoom((req.params as { id: string }).id, who(req).uid);
		return {};
	});

	// ---- videos ----
	app.get("/api/resolve", async req => {
		const s = who(req);
		limit(`resolve:${s.uid}`, 20, 30);
		limit(`resolve:${req.ip}`, 60, 60);
		const url = String((req.query as any).url ?? "").slice(0, 2000);
		const own = uploads.byLink(url.trim());
		if (own) return [own];
		const found = await media.resolve(url);
		return found.length === 1 && found[0].kind === "youtube" ? [{ ...found[0], start: media.startTime(url) }] : found;
	});
	app.get("/api/search", async req => {
		const s = who(req);
		limit(`search:${s.uid}`, 10, 10);
		limit(`search:${req.ip}`, 20, 20);
		return media.search(String((req.query as any).q ?? ""));
	});
	app.get("/api/segments/:id", async (req, reply) => {
		limit(`segments:${req.ip}`, 30, 30);
		reply.header("cache-control", "public, max-age=3600");
		const kinds = (req.query as any).kinds;
		return media.segments((req.params as { id: string }).id, typeof kinds === "string" ? kinds : undefined).catch(() => []);
	});

	// ---- calls ----
	app.get("/api/ice", async req => {
		const s = who(req);
		limit(`ice:${s.uid}`, 20, 20);
		const servers: object[] = config.stunUrls.length ? [{ urls: config.stunUrls }] : [];
		if (config.turnUrls.length && config.turnSecret) {
			// Time-limited login that coturn checks with the shared secret (use-auth-secret).
			const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${s.uid}`;
			const credential = crypto.createHmac("sha1", config.turnSecret).update(username).digest("base64");
			servers.push({ urls: config.turnUrls, username, credential });
		}
		return { iceServers: servers };
	});

	// ---- uploads ----
	app.addContentTypeParser("application/octet-stream", { bodyLimit: config.chunk }, (_req, payload, done) =>
		done(null, payload),
	);
	app.addContentTypeParser("text/plain", { parseAs: "string", bodyLimit: 1_000_000 }, (_req, text, done) => done(null, text));
	app.get("/api/uploads", async req => uploads.library(who(req)));
	app.post("/api/uploads", async req => {
		const s = who(req);
		limit(`upload:${req.ip}`, 10, 5);
		return uploads.start(s, body(req));
	});
	app.get("/api/uploads/:id", async req => uploads.status(who(req), (req.params as any).id));
	app.put("/api/uploads/:id", { bodyLimit: config.chunk }, async req => {
		const at = Number((req.query as any).offset);
		return uploads.append(who(req), (req.params as any).id, at, req.body as NodeJS.ReadableStream as any);
	});
	app.delete("/api/uploads/:id", async req => {
		await uploads.destroy(who(req), (req.params as any).id);
		return {};
	});
	app.post("/api/uploads/subtitles", async req => {
		const s = who(req);
		limit(`subs:${s.uid}`, 5, 5);
		return uploads.subtitles(s, String(req.body ?? ""));
	});

	app.get("/api/drive", (req, reply) => driveStream(req, reply));
	app.post("/api/drive", async req => {
		const s = who(req);
		limit(`drive:${s.uid}`, 30, 30);
		return { url: driveTicket(s.uid, body(req).id, body(req).key) };
	});

	await app.register(fastifyStatic, {
		root: config.mediaDir,
		prefix: "/media/",
		index: false,
		immutable: true,
		maxAge: "30d",
		allowedPath: p => !p.endsWith(".part"),
		setHeaders: (reply, p) => {
			// These two grow while a video is being converted, so an old copy must never be used.
			if (/\.(m3u8|m4s)$/.test(p)) reply.header("cache-control", "no-store");
		},
	});

	// ---- web app ----
	const web = path.join(root, "web/dist");
	if (fs.existsSync(web)) {
		await app.register(fastifyStatic, {
			root: web,
			prefix: "/",
			decorateReply: false,
			cacheControl: false,
			setHeaders: (reply, p) => {
				reply.header(
					"cache-control",
					p.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
				);
			},
		});
		const index = fs.readFileSync(path.join(web, "index.html"), "utf8");
		app.setNotFoundHandler((req, reply) => {
			if (req.method !== "GET" || /^\/(api|media|assets)\//.test(req.url))
				return reply.code(404).send({ error: "Not found." });
			// A room link that ends up on some page must not end up in search results.
			if (req.url.startsWith("/r/")) reply.header("x-robots-tag", "noindex, nofollow");
			return reply.header("cache-control", "no-cache").type("text/html").send(index);
		});
	}

	// ---- realtime ----
	const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
	const perIp = new Map<string, number>();
	app.server.on("upgrade", (req, socket, head) => {
		if (req.url?.split("?")[0] !== "/ws") return socket.destroy();
		const chain = String(req.headers["x-forwarded-for"] ?? "").split(",").map(s => s.trim()).filter(Boolean);
		const ip = (config.proxyHops && chain.at(-config.proxyHops)) || req.socket.remoteAddress || "?";
		const open = perIp.get(ip) ?? 0;
		if (open >= 40) return socket.destroy();
		wss.handleUpgrade(req, socket, head, ws => {
			perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
			ws.on("close", () => {
				const n = (perIp.get(ip) ?? 1) - 1;
				if (n > 0) perIp.set(ip, n);
				else perIp.delete(ip);
			});
			hub.accept(ws, ip);
		});
	});
	app.addHook("preClose", async () => {
		for (const ws of wss.clients) ws.close(1012, "restart");
		hub.flush();
	});
	return app;
}
