import worker from "./handler.ts";
import { authUnavailableResponse, createAuth, type AuthEnv } from "./auth.ts";
import { consentGet, consentPost, loginGet, loginPost } from "./oauth-pages.ts";
import { renderErrorPage } from "./pages.ts";

// Worker entry point. Better Auth's endpoints and discovery metadata are
// served from this request's env (secret + D1); /login and /consent are the
// server-rendered UI pages Better Auth redirects to; /mcp is the protected
// MCP endpoint.
export default {
	async fetch(request: Request, requestEnv: Env, ctx: ExecutionContext) {
		const pathname = new URL(request.url).pathname;

		if (pathname === "/login" || pathname === "/login/") {
			if (request.method === "GET") return loginGet(request);
			if (request.method === "POST") {
				let auth;
				try {
					auth = createAuth(requestEnv as AuthEnv);
				} catch (error) {
					return authUnavailableResponse(error instanceof Error ? error.message : String(error));
				}
				return loginPost(request, auth);
			}
			return new Response("Method Not Allowed", { status: 405 });
		}

		if (pathname === "/consent" || pathname === "/consent/") {
			let auth;
			try {
				auth = createAuth(requestEnv as AuthEnv);
			} catch (error) {
				return authUnavailableResponse(error instanceof Error ? error.message : String(error));
			}
			if (request.method === "GET") return consentGet(request, auth);
			if (request.method === "POST") return consentPost(request, auth);
			return new Response("Method Not Allowed", { status: 405 });
		}

		if (
			pathname.startsWith("/api/auth/") ||
			pathname.startsWith("/.well-known/")
		) {
			let auth;
			try {
				auth = createAuth(requestEnv as AuthEnv);
			} catch (error) {
				return authUnavailableResponse(error instanceof Error ? error.message : String(error));
			}
			return await auth.handler(request);
		}

		if (pathname === "/mcp" || pathname === "/mcp/") {
			return await worker.fetch(request, requestEnv, ctx);
		}

		if (pathname === "/select-company") {
			// Not needed: personal company is created on first sign-in and set
			// active on the session, so postLogin never redirects here.
			return renderErrorPage("Company selection is not required; sign in to continue.", 404);
		}

		return new Response("Not Found", { status: 404 });
	},
};
