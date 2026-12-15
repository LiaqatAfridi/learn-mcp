import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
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
	"https://learn-mcp-step-04.liaqat-mcp.workers.dev/.well-known/oauth-protected-resource";

/**
 * A protected-resource 401. RFC 9728 clients follow resource_metadata to learn
 * where to sign in, so the header always carries that URL.
 */
function unauthorized(): Response {
	return new Response("Unauthorized", {
		status: 401,
		headers: {
			"WWW-Authenticate": `Bearer resource_metadata="${PROTECTED_RESOURCE_METADATA_URL}"`,
		},
	});
}

type McpHandler = ReturnType<typeof createMcpHandler>;

/**
 * One handler per verified identity. Each handler owns its own in-process
 * change-event bus, so a resources/list_changed notice published by one user's
 * tool call can only reach that user's open subscriptions/listen streams.
 */
const handlersByScope = new Map<string, McpHandler>();

function handlerFor(identity: ServerIdentity): McpHandler {
	const scope = `${identity.orgId}:${identity.userId}`;
	const existing = handlersByScope.get(scope);
	if (existing) return existing;

	let publishChange = () => {};
	const handler = createMcpHandler((ctx) => {
		const verified = (ctx.authInfo?.extra as ServerIdentity | undefined) ?? identity;
		return createServer(env, verified, () => publishChange());
	});
	publishChange = () => handler.notify.resourcesChanged();
	handlersByScope.set(scope, handler);
	return handler;
}

/** Read the verified identity from ctx.authInfo.extra — the seam both the
 * production verifier and the test helper use. */
function identityFromOptions(options?: unknown): ServerIdentity | undefined {
	if (!options || typeof options !== "object") return undefined;
	const authInfo = (options as { authInfo?: { extra?: unknown } }).authInfo;
	if (!authInfo || typeof authInfo !== "object") return undefined;
	const extra = authInfo.extra;
	if (!extra || typeof extra !== "object") return undefined;
	return extra as ServerIdentity;
}

/** Named export for the test suite. A call with no verified identity is
 * refused before a server is built. */
export const handler = {
	async fetch(request: Request, options?: any) {
		const identity = identityFromOptions(options);
		if (!identity?.orgId || !identity?.userId) return unauthorized();
		return handlerFor(identity).fetch(request, options);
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
