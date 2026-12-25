import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// The test databases are local-only. They are injected as test bindings from
// .dev.vars (never from cloudflare.config.ts), so a deploy has no test URL to
// upload and no required test secret. Values are read here and never printed.
function localValue(key: string): string {
	let text = "";
	try {
		text = readFileSync(".dev.vars", "utf8");
	} catch {
		return "";
	}
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1 || trimmed.slice(0, eq).trim() !== key) continue;
		const raw = trimmed.slice(eq + 1).trim();
		return /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
	}
	return "";
}

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			// Unit tests and CI run entirely on local bindings: no Workers AI
			// network call and no Cloudflare login.
			remoteBindings: false,
			miniflare: {
				bindings: {
					TEST_DATABASE_URL: localValue("TEST_DATABASE_URL"),
					TEST_ENTERPRISE_DATABASE_URL: localValue("TEST_ENTERPRISE_DATABASE_URL"),
					EMBED_TEST_MODEL: "test-lexicon-v1",
				},
			},
		}),
	],
	// Each integration test opens real Neon connections through several tool
	// calls, so the default five seconds is too short.
	test: { testTimeout: 30000 },
});
