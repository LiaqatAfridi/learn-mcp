import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import type { McpHandlerRequestOptions } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createServer } from "./server.ts";
import type { ServerIdentity } from "./identity.ts";
import {
	authUnavailableResponse,
	createAuth,
	loadVerifiedIdentity,
	RESOURCE_URL_FOR_AUTH,
	type AuthEnv,
} from "./auth.ts";

const PROTECTED_RESOURCE_METADATA_URL =
	"https://learn-mcp-step-06.liaqat-mcp.workers.dev/.well-known/oauth-protected-resource";

/** A protected-resource 401. RFC 9728 clients follow resource_metadata to
 * learn where to sign in, so the header always carries that URL. */
function unauthorized(): Response {
	return new Response("Unauthorized", {
		status: 401,
		headers: {
			"WWW-Authenticate": `Bearer resource_metadata="${PROTECTED_RESOURCE_METADATA_URL}"`,
		},
	});
}

type McpHandler = ReturnType<typeof createMcpHandler>;

type HandlerOptions = McpHandlerRequestOptions & {
	/** Test seam: point data tools at the Neon test branch instead of the deployed
	 * Hyperdrive binding. The deployed Worker never passes this. */
	databaseUrl?: string;
};

const handlersByScope = new Map<string, McpHandler>();

function handlerFor(identity: ServerIdentity, databaseUrl?: string): McpHandler {
	const scope = `${databaseUrl ? "test:" : ""}${identity.orgId}:${identity.userId}`;
	const existing = handlersByScope.get(scope);
	if (existing) return existing;

	const handler = createMcpHandler((ctx) => {
		const verified = (ctx.authInfo?.extra as ServerIdentity | undefined) ?? identity;
		const serverEnv: Env = databaseUrl
			? { ...env, HYPERDRIVE: { connectionString: databaseUrl } as Env["HYPERDRIVE"] }
			: env;
		return createServer(serverEnv, verified);
	});
	handlersByScope.set(scope, handler);
	return handler;
}

/** Named export for the test suite. A call with no verified identity is
 * refused before a server is built. */
export const handler = {
	async fetch(request: Request, options?: HandlerOptions) {
		const identity = options?.authInfo?.extra as ServerIdentity | undefined;
		if (!identity?.orgId || !identity?.userId) return unauthorized();
		return handlerFor(identity, options?.databaseUrl).fetch(request, options);
	},
};

/** Worker entry point. The auth instance comes from createAuth(requestEnv),
 * so token verification and the membership lookup both use this request's
 * secret and D1 binding. */
export default {
	async fetch(request: Request, requestEnv: Env, ctx: ExecutionContext) {
		let auth;
		try {
			auth = createAuth(requestEnv as AuthEnv);
		} catch (error) {
			return authUnavailableResponse(error instanceof Error ? error.message : String(error));
		}

		const verify = requireMcpAuth(
			auth,
			async (verifiedRequest, claims) => {
				// Re-read the member row from D1 through Better Auth on every call.
				const identity = await loadVerifiedIdentity(auth, {
					sub: claims.sub,
					orgId: claims.orgId,
				});
				if (!identity) return unauthorized();
				return handler.fetch(verifiedRequest, {
					authInfo: {
						token: "verified",
						clientId: typeof claims.client_id === "string" ? claims.client_id : "",
						scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
						extra: identity,
					},
				});
			},
			{ resource: RESOURCE_URL_FOR_AUTH },
		);
		return verify(request);
	},
} satisfies ExportedHandler<Env>;
