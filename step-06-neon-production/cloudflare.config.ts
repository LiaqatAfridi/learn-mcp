import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID that `npx cf d1 create --name learn-mcp-step-06-auth` printed.
const authDbId = "3d59dc5c-d632-4eee-acc0-d9256f63be9f";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-19",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1(authDbId ? { id: authDbId } : undefined),
			// Pools Neon connections for the deployed Worker. Replace the
			// placeholder with the ID printed by `cf hyperdrive create`.
			HYPERDRIVE: bindings.hyperdrive({
				id: process.env.HYPERDRIVE_ID ?? "4e768d5f886042c98d951a111b26fc63",
				// cf dev reads this from .env; the string is never written in config.
				dev: {
					connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
				},
			}),
			// Test-only: the Neon branch the integration tests migrate and query.
			// Local tests read it from .dev.vars; it is never used by the tools
			// in a deployed Worker.
			TEST_DATABASE_URL: bindings.secret(),
			// Declared so `cf dev` reads the value from .dev.vars and a real
			// deploy requires `cf workers secrets update` (no default secret).
			BETTER_AUTH_SECRET: bindings.secret(),
			// Local dev only; production uses the deployed https baseURL.
			BETTER_AUTH_URL: bindings.text(""),
		},
	},
});
