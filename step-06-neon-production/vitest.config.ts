import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
	// Each integration test opens real Neon connections through several tool
	// calls, so the default five seconds is too short.
	test: { testTimeout: 30000 },
});
