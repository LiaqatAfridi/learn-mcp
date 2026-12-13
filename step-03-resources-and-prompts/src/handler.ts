import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// One handler for the whole Worker. The handler is created at module scope so
// every request shares one subscriptions/listen bus: the notes tools publish
// resources/list_changed there after a create or delete, and a client with an
// open subscriptions/listen stream receives it.
//
// The factory still builds a fresh McpServer per request, and `env` from
// cloudflare:workers is this request's env, so the tools reach this step's
// NOTES binding without keeping anything between requests.
//
// A notice only reaches streams served by this same handler instance. If
// Cloudflare runs another copy (isolate) of the Worker, a tool call there
// publishes on that copy's bus, and a client listening on this copy hears
// nothing. That is fine here: the notice is a hint, clients also refresh lists
// on their own schedule, and this step tests it against a local `cf dev` run.
let notifyNotesChanged = () => {};

export const handler = createMcpHandler(() => createServer(env, () => notifyNotesChanged()));

notifyNotesChanged = () => handler.notify.resourcesChanged();
