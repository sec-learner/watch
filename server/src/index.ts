import { buildApp } from "./app.ts";
import { purgeSessions } from "./auth.ts";
import { dailyBackup } from "./backup.ts";
import { config } from "./config.ts";
import { flush } from "./hub.ts";
import { checkRelease } from "./release.ts";
import { missingThumbs, purgeUploads, resumeConversions } from "./uploads.ts";

const app = await buildApp();
resumeConversions();
missingThumbs().catch(e => console.error("pictures failed:", e));
await app.listen({ port: config.port, host: config.host });
console.log(`equzex watch is running on port ${config.port}`);

const clean = () => {
	purgeSessions();
	purgeUploads().catch(e => console.error("upload cleanup failed:", e));
};
const hourly = () => {
	checkRelease();
	dailyBackup().then(
		file => file && console.log(`backup written: ${file}`),
		e => console.error("backup failed:", e),
	);
};
clean();
hourly();
setInterval(clean, 15 * 60_000).unref();
setInterval(hourly, 60 * 60_000).unref();

for (const sig of ["SIGTERM", "SIGINT"] as const)
	process.once(sig, () => {
		// Browsers may keep connections open; do not wait for them forever.
		setTimeout(() => process.exit(0), 3000).unref();
		app.close().finally(() => {
			flush();
			process.exit(0);
		});
	});
