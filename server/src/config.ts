import path from "node:path";

const env = process.env;
const int = (name: string, fallback: number) => {
	const n = Number(env[name] || fallback);
	if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
	return n;
};
const trim = (s: string | undefined) => (s ?? "").replace(/\/+$/, "");

const dataDir = path.resolve(env.DATA_DIR ?? "data");

export const config = {
	port: int("PORT", 8080),
	host: env.HOST ?? "0.0.0.0",
	dataDir,
	mediaDir: path.resolve(env.MEDIA_DIR ?? path.join(dataDir, "media")),
	/** One copy of the database per day. */
	backupDir: path.resolve(env.BACKUP_DIR || path.join(dataDir, "backups")),
	/** Public address of the site, used in emails. */
	publicUrl: trim(env.PUBLIC_URL) || "http://localhost:8080",
	/** Set these to a host that bypasses Cloudflare when uploads are large. Empty = same origin. */
	uploadBase: trim(env.UPLOAD_BASE_URL),
	mediaBase: trim(env.MEDIA_BASE_URL),
	/** How many reverse proxies in front of us may be trusted for X-Forwarded-For. */
	proxyHops: int("PROXY_HOPS", 0),
	youtubeKey: env.YOUTUBE_API_KEY ?? "",
	turnUrls: (env.TURN_URLS ?? "").split(",").map(s => s.trim()).filter(Boolean),
	turnSecret: env.TURN_SECRET ?? "",
	stunUrls: (env.STUN_URLS ?? "stun:stun.l.google.com:19302").split(",").filter(Boolean),
	smtpUrl: env.SMTP_URL ?? "",
	mailFrom: env.MAIL_FROM ?? "equzex <no-reply@equzex.in>",
	maxUpload: int("MAX_UPLOAD_BYTES", 2 * 1024 ** 3),
	/** Total bytes one account may keep. */
	quota: int("QUOTA_BYTES", 5 * 1024 ** 3),
	/** Total bytes all uploads together may use. */
	storageCap: int("STORAGE_CAP_BYTES", 15 * 1024 ** 3),
	guestUploadHours: int("GUEST_UPLOAD_HOURS", 12),
	/** GitHub repository whose releases hold the Android app. Empty = do not look for new versions. */
	appRepo: env.APP_REPO ?? "sec-learner/watch",
	metricsToken: env.METRICS_TOKEN ?? "",
	/** SHA-256 of the APK signing key. Lets Android open room links in the app without asking. */
	androidCert: (env.ANDROID_CERT_SHA256 ?? "").trim().toUpperCase(),
	chunk: 8 * 1024 * 1024,
};
