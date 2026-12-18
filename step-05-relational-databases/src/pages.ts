/** Minimal server-rendered pages for the OAuth login and consent steps.
 * Every value that came from a request is escaped before it reaches HTML. */

export function escapeHtml(input: unknown): string {
	return String(input ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function page(title: string, body: string): Response {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} - Stockroom</title></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
		{ status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
	);
}

/** Better Auth redirects here with the signed authorization request in the
 * query string. We pass it back unchanged as `oauth_query` so the authorize
 * flow resumes after sign-in (signature and expiry are checked server-side
 * by Better Auth). */
export function renderLoginPage(oauthQuery: string, error?: string | null): Response {
	const notice = error
		? `<p role="alert" class="error">${escapeHtml(error)}</p>`
		: "";
	const hidden = `<input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}">`;
	const body = `${notice}
<p>Sign in to Stockroom to continue to the application that asked for access.</p>
<h2>Sign in</h2>
<form method="post" action="/login">
	${hidden}
	<input type="hidden" name="action" value="sign-in">
	<label>Email <input type="email" name="email" required autocomplete="email"></label>
	<label>Password <input type="password" name="password" required autocomplete="current-password"></label>
	<button type="submit">Sign in</button>
</form>
<h2>Create account</h2>
<form method="post" action="/login">
	${hidden}
	<input type="hidden" name="action" value="sign-up">
	<label>Name <input type="name" name="name" required autocomplete="name"></label>
	<label>Email <input type="email" name="email" required autocomplete="email"></label>
	<label>Password <input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
	<button type="submit">Create account</button>
</form>`;
	return page("Sign in", body);
}

export type ConsentView = {
	clientName: string;
	clientIdHost?: string;
	redirectUri: string;
	redirectHost?: string;
	scopes: string;
	oauthQuery: string;
	error?: string | null;
};

/** The signed query was verified before this was called, and the client was
 * loaded through Better Auth's API with the session cookie. Client-supplied
 * text is rendered as text, never as markup or a hotlinked image. */
export function renderConsentPage(view: ConsentView): Response {
	const notice = view.error
		? `<p role="alert" class="error">${escapeHtml(view.error)}</p>`
		: "";
	const hidden = `<input type="hidden" name="oauth_query" value="${escapeHtml(view.oauthQuery)}"><input type="hidden" name="scope" value="${escapeHtml(view.scopes)}">`;
	const body = `${notice}
<p><strong>${escapeHtml(view.clientName)}</strong> is asking for access to your Stockroom account.</p>
${view.clientIdHost ? `<p>Application identity: ${escapeHtml(view.clientIdHost)}</p>` : ""}
${view.redirectHost ? `<p>You will be sent back to: ${escapeHtml(view.redirectHost)}</p>` : `<p>You will be sent back to: ${escapeHtml(view.redirectUri)}</p>`}
<p>Requested access: ${escapeHtml(view.scopes || "openid")}</p>
<form method="post" action="/consent">
	${hidden}
	<button type="submit" name="accept" value="true">Allow</button>
	<button type="submit" name="accept" value="false">Deny</button>
</form>`;
	return page("Allow access", body);
}

/** Plain-text error page. Messages may contain values supplied in a URL. */
export function renderErrorPage(message: string, status = 400): Response {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Error</title></head><body><main><h1>Unable to continue</h1><p role="alert">${escapeHtml(message)}</p></main></body></html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
	);
}
