import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// The server is built per request, inside fetch, so its tools can read this
// request's bindings (NOTES). A handler created at module scope would capture
// no env at all. The handler itself is still stateless: nothing is kept
// between requests, because any copy of the Worker may answer the next call.
export default {
	fetch(request, env, ctx) {
		return createMcpHandler(() => createServer(env))(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
