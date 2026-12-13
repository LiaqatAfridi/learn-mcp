import { handler } from "./handler.ts";

// createMcpHandler returns a callable with a fetch property, and Cloudflare's
// test plugin treats a function default export as a WorkerEntrypoint class, so
// export a plain object that forwards to the handler instead.
export default {
	fetch(request, requestEnv, ctx) {
		return handler(request, requestEnv, ctx);
	},
} satisfies ExportedHandler<Env>;
