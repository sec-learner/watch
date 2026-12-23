import type { ServerInfo } from "../../shared/protocol.ts";
import { config } from "./config.ts";

/** The newest app on the GitHub releases page. Phones compare it with their own version. */
export let newestApp: ServerInfo["app"];

export function readRelease(r: any): ServerInfo["app"] {
	const version = /^v?(\d+(?:\.\d+){1,3})$/.exec(String(r?.tag_name))?.[1];
	const url = r?.assets?.find?.((a: any) => String(a?.name).endsWith(".apk"))?.browser_download_url;
	return version && typeof url === "string" && url.startsWith("https://github.com/") ? { version, url } : undefined;
}

export async function checkRelease(): Promise<void> {
	if (!config.appRepo) return;
	try {
		const r = await fetch(`https://api.github.com/repos/${config.appRepo}/releases/latest`, {
			headers: { accept: "application/vnd.github+json", "user-agent": "equzex-watch" },
			signal: AbortSignal.timeout(10_000),
		});
		// 404: nothing has been released yet.
		if (r.ok) newestApp = readRelease(await r.json());
		else if (r.status === 404) newestApp = undefined;
	} catch {
		// Tried again in an hour. Until then the last answer stays.
	}
}
