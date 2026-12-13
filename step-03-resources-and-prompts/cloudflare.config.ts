import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID that `npx cf kv namespaces create --title learn-mcp-step-03-notes`
// prints. While it is empty, `cf dev` and the tests use a local namespace, so
// nothing is shared with the live one. Paste the ID before you deploy. Every
// step keeps its own namespace, so earlier steps keep working while they are
// graded.
const notesNamespaceId = "28c1e476d6b84c6781285a894f0db709";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			NOTES: bindings.kv(notesNamespaceId ? { id: notesNamespaceId } : undefined),
		},
	},
});
