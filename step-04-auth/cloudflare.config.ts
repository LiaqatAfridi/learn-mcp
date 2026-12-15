import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID that `npx cf kv namespaces create --title learn-mcp-step-04-notes`
// prints. While it is empty, `cf dev` and the tests use a local namespace, so
// nothing is shared with the live one. Paste the ID before you deploy. Every
// step keeps its own namespace, so earlier steps keep working while they are
// graded.
const notesNamespaceId = "8f7996fbd04c4e1e9e9d1a208c68a106";

// The ID that `cf d1 create --name learn-mcp-step-04-auth` prints.
const authDbId = "7170788c-5c77-484e-82d6-b6629737b975";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-13",
		entrypoint,
		env: {
			NOTES: bindings.kv(notesNamespaceId ? { id: notesNamespaceId } : undefined),
			AUTH_DB: bindings.d1(authDbId ? { id: authDbId } : undefined),
			// Declared so `cf dev` reads the value from .dev.vars and a real
			// deploy requires `cf workers secrets update` (no default secret).
			BETTER_AUTH_SECRET: bindings.secret(),
			// Local dev only; production uses the deployed https baseURL.
			BETTER_AUTH_URL: bindings.text(""),
		},
	},
});