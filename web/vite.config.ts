import preact from "@preact/preset-vite";
import { defineConfig } from "vite";

const server = "http://localhost:8080";
export default defineConfig({
	plugins: [preact()],
	build: { chunkSizeWarningLimit: 1200 },
	server: { proxy: { "/api": server, "/media": server, "/ws": { target: server, ws: true } } },
});
