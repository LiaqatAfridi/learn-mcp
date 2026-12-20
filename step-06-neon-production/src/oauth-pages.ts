import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { AppAuth } from "./auth.ts";
import { renderConsentPage, renderErrorPage, renderLoginPage, type ConsentView } from "./pages.ts";

/** Keep only the signed parameters. The helper from the OAuth provider docs
 * filters out this page's own parameters so the signature still verifies. */
function signedQuery(url: URL): string {
	const params = url.searchParams;
	const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
	return new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
}

function redirectTo(url: string, headers?: Headers): Response {
	const out = new Headers({ Location: url || "/" });
	if (headers) {
		for (const cookie of headers.getSetCookie?.() ?? []) out.append("Set-Cookie", cookie);
	}
	return new Response(null, { status: 302, headers: out });
}

function errorMessage(error: unknown, fallback: string): string {
	if (error instanceof Error) return error.message || fallback;
	if (error && typeof error === "object") {
		const body = error as { body?: { message?: string }; message?: string };
		return body.body?.message ?? body.message ?? fallback;
	}
	return fallback;
}

/** GET /login: render the sign-in and create-account forms. The signed query
 * from Better Auth's authorize redirect is preserved verbatim in a hidden
 * field and posted back as `oauth_query`. */
export function loginGet(request: Request): Response {
	const url = new URL(request.url);
	const error = url.searchParams.get("error");
	return renderLoginPage(url.search.slice(1), error);
}

/** POST /login: sign in or up through Better Auth, then follow the URL the
 * OAuth provider returned so the authorization flow continues. */
export async function loginPost(request: Request, auth: AppAuth): Promise<Response> {
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return renderErrorPage("Invalid form submission", 400);
	}
	const action = String(form.get("action") ?? "sign-in");
	const email = String(form.get("email") ?? "").trim();
	const password = String(form.get("password") ?? "");
	const name = String(form.get("name") ?? "").trim();
	const oauth_query = String(form.get("oauth_query") ?? "");
	if (!email || !password) return renderErrorPage("Email and password are required", 400);

	try {
		const headers = new Headers(request.headers);
		// auth.api takes a JSON body; the browser's form content-type must not
		// leak into this internal call or it re-encodes the signed query.
		headers.set("content-type", "application/json");
		const common = { body: { email, password, oauth_query }, headers, returnHeaders: true as const };
		const result =
			action === "sign-up"
				? await auth.api.signUpEmail({ ...common, body: { ...common.body, name } })
				: await auth.api.signInEmail(common);
		const next =
			(result.response as { url?: string } | null)?.url ?? "/";
		return redirectTo(next, result.headers);
	} catch (error) {
		console.error("OAuth login failed:", error instanceof Error ? error.message : error);
		return renderErrorPage(errorMessage(error, "Sign-in failed"), 400);
	}
}

/** GET /consent: verify the signed query, load the client through Better
 * Auth's API, and render the requested scope and redirect host. */
export async function consentGet(request: Request, auth: AppAuth): Promise<Response> {
	const url = new URL(request.url);
	const query = signedQuery(url);
	const { secret } = await auth.$context;
	if (!(await verifyOAuthQueryParams(query, secret))) {
		return renderErrorPage("Invalid or expired authorization request", 400);
	}
	const params = new URLSearchParams(query);
	const clientId = params.get("client_id") ?? "";
	const scopes = params.get("scope") ?? "";
	const redirectUri = params.get("redirect_uri") ?? "";

	let clientName = clientId || "Unknown application";
	try {
		const client = (await auth.api.getOAuthClientPublic({
			query: { client_id: clientId },
			headers: request.headers,
		})) as { client_name?: string; name?: string };
		if (client?.client_name || client?.name) clientName = client.client_name ?? client.name!;
	} catch {
		// Show the signed client_id if the client cannot be loaded.
	}

	let clientIdHost: string | undefined;
	try {
		clientIdHost = new URL(clientId).host;
	} catch {
		// A non-URL client_id has no host to show.
	}
	let redirectHost: string | undefined;
	try {
		redirectHost = new URL(redirectUri).host;
	} catch {
		// Private-use native callbacks have no host; show the whole URI.
	}

	const view: ConsentView = {
		clientName,
		clientIdHost,
		redirectUri,
		redirectHost,
		scopes,
		oauthQuery: query,
		error: url.searchParams.get("error"),
	};
	return renderConsentPage(view);
}

/** POST /consent: send the user's choice to Better Auth with the same signed
 * query, then follow the URL it returns (the client callback or an error). */
export async function consentPost(request: Request, auth: AppAuth): Promise<Response> {
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return renderErrorPage("Invalid form submission", 400);
	}
	const accept = String(form.get("accept") ?? "false") === "true";
	const oauth_query = String(form.get("oauth_query") ?? "");
	const scope = String(form.get("scope") ?? "").trim();
	const { secret } = await auth.$context;
	if (!(await verifyOAuthQueryParams(oauth_query, secret))) {
		return renderErrorPage("Invalid or expired authorization request", 400);
	}
	try {
		const result = await auth.api.oauth2Consent({
			body: { accept, oauth_query, ...(scope ? { scope } : {}) },
			headers: request.headers,
			returnHeaders: true,
		});
		return redirectTo((result.response as { url?: string } | null)?.url ?? "/", result.headers);
	} catch (error) {
		return renderErrorPage(errorMessage(error, "Consent could not be recorded"), 400);
	}
}
