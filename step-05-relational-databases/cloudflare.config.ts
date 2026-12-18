import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID that `npx cf d1 create --name learn-mcp-step-05-auth` printed.
const authDbId = "17e480e6-137f-4918-ba41-202f3cfd7303";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-17",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1(authDbId ? { id: authDbId } : undefined),
			// Neon business data. No default secret: local runs read .dev.vars,
			// and a deploy needs `cf workers secrets update DATABASE_URL`.
			DATABASE_URL: bindings.secret(),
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
