import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The ID that `cf kv namespaces create --title learn-mcp-step-02-notes` prints.
// While it is empty, `cf dev` and the tests use a local namespace, so nothing
// is shared with the live one. Paste the ID before you deploy. Every earlier
// step keeps its own namespace, so they keep working while they are graded.
const notesNamespaceId = "b36ec82c4bfd414d9c17b6cde4392232";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			NOTES: bindings.kv(notesNamespaceId ? { id: notesNamespaceId } : undefined),
		},
	},
});
