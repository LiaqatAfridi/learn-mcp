import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID `npx cf d1 create --name learn-mcp-step-08-auth` printed.
// This step gets its own auth database; never reuse step 07's ID.
const authDbId = "3ecdaa5c-d856-4378-b217-8f55e743895b";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-23",
		entrypoint,
		// Request logs and traces must be on for `cf observability tail` to
		// show the OAuth and /mcp calls a client makes.
		observability: {
			enabled: true,
			headSamplingRate: 1,
			logs: { enabled: true, headSamplingRate: 1, invocationLogs: true, persist: true },
			traces: { enabled: true, headSamplingRate: 1, persist: true },
		},
		env: {
			// bge-m3 embeddings on Workers AI, 1,024 dimensions. The same model
			// embeds passages and questions; the stored model name is checked.
			AI: bindings.ai(),
			AUTH_DB: bindings.d1(authDbId ? { id: authDbId } : undefined),
			// Per-company settings cache. Keys are always built with tenantKey(),
			// never a bare "settings" key that two companies could share.
			SETTINGS_KV: bindings.kv({ id: "22ffcbcb1b4a4f01bdb9f50b1aa14acc" }),
			// Pools Neon connections for the deployed Worker. These IDs are for
			// this step's own Neon branches, never step 07's Hyperdrive configs.
			// Query caching is off on both, and the tenant router chooses between them.
			HYPERDRIVE: bindings.hyperdrive({
				id: "3612a7f075654732a822f1cf64b68bfb",
				// cf dev reads this from .env; the string is never written in config.
				dev: {
					connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
				},
			}),
			// Dedicated Neon database for the enterprise tier, behind the same
			// tenant router. No tool knows this binding exists.
			ENTERPRISE_HYPERDRIVE: bindings.hyperdrive({
				id: "930f4a0f5c604c95908a9feb7197841d",
				dev: {
					connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_HYPERDRIVE,
				},
			}),
			// Test-only, local values: Vitest reads these from .dev.vars and the
			// tests pass them as a databaseUrl override. They are not secrets,
			// are never uploaded, and no deployed tool reads them.
			TEST_DATABASE_URL: bindings.text(""),
			TEST_ENTERPRISE_DATABASE_URL: bindings.text(""),
			// When set to "test-lexicon-v1", embeddings use the deterministic
			// test model so CI needs no Workers AI network call. Empty on deploy.
			EMBED_TEST_MODEL: bindings.text(""),
			// Declared so `cf dev` reads the value from .dev.vars and a real
			// deploy requires `cf workers secrets update` (no default secret).
			BETTER_AUTH_SECRET: bindings.secret(),
			// Local dev only; production uses the deployed https baseURL.
			BETTER_AUTH_URL: bindings.text(""),
		},
	},
});
