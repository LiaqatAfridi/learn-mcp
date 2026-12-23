import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID `npx cf d1 create --name learn-mcp-step-07-auth` printed.
// This step gets its own auth database; never reuse step 06's ID.
const authDbId = "61f6df15-ffaa-45a0-b457-11a516e3a47c";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-21",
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
			AUTH_DB: bindings.d1(authDbId ? { id: authDbId } : undefined),
			// Per-company settings cache. Keys are always built with tenantKey(),
			// never a bare "settings" key that two companies could share.
			SETTINGS_KV: bindings.kv({ id: "9e2cb1004f404cb99f2bb42a297614dd" }),
			// Pools Neon connections for the deployed Worker. These IDs are for
			// this step's own Neon branches, which are children of the empty
			// production branch -- never step 06's branch. Query caching is off
			// on both configs, and the tenant router chooses between them.
			HYPERDRIVE: bindings.hyperdrive({
				id: process.env.HYPERDRIVE_ID ?? "c4ca519ee4fc4422b4d77e01aefc02d7",
				// cf dev reads this from .env; the string is never written in config.
				dev: {
					connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
				},
			}),
			// Dedicated Neon database for the enterprise tier, behind the same
			// tenant router. No tool knows this binding exists.
			ENTERPRISE_HYPERDRIVE: bindings.hyperdrive({
				id: process.env.ENTERPRISE_HYPERDRIVE_ID ?? "18dc55b4b592403aa8d878a6f1f36a3f",
				dev: {
					connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_HYPERDRIVE,
				},
			}),
			// Test-only, local values: Vitest reads these from .dev.vars and the
			// tests pass them as a databaseUrl override. They are not secrets,
			// are never uploaded, and no deployed tool reads them.
			TEST_DATABASE_URL: bindings.text(""),
			TEST_ENTERPRISE_DATABASE_URL: bindings.text(""),
			// Declared so `cf dev` reads the value from .dev.vars and a real
			// deploy requires `cf workers secrets update` (no default secret).
			BETTER_AUTH_SECRET: bindings.secret(),
			// Local dev only; production uses the deployed https baseURL.
			BETTER_AUTH_URL: bindings.text(""),
		},
	},
});
