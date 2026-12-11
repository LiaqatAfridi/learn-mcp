import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Create the handler once, when the isolate starts. It holds no request data,
// so any copy of the Worker can serve any request. The handler calls
// createServer() to build a fresh McpServer for each request and serves the MCP
// endpoint at /mcp by default.
const handler = createMcpHandler(createServer);

export default {
	fetch(request, env, ctx) {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
