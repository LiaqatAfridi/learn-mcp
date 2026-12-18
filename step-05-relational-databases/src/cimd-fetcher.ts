import { validateClientIdUrl } from "@better-auth/cimd";

/**
 * Redirects a Client ID Metadata Document must never follow. Better Auth's
 * CIMD plugin revalidates cached documents with If-None-Match, so a 304 Not
 * Modified is a normal, accepted response and is deliberately not in this set.
 */
const REFUSED_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The fetch transport for Client ID Metadata Documents on Cloudflare Workers.
 *
 * Workers cannot pin DNS the way the Node transport does, so this transport
 * enforces what it can at the Fetch boundary: HTTPS only, public hosts only,
 * GET/HEAD only, and an explicit `redirect: "manual"` so redirects are refused
 * rather than followed. A 304 is passed back to the CIMD plugin for cache
 * revalidation. This function is exported so each case can be tested.
 */
export async function cimdFetchClientMetadataResource(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const url =
		typeof input === "string"
			? new URL(input)
			: input instanceof URL
				? input
				: new URL(input.url);

	if (url.protocol !== "https:") {
		throw new Error("CIMD metadata URL must use HTTPS");
	}

	const invalidUrl = validateClientIdUrl(url.href);
	if (invalidUrl) {
		throw new Error(`CIMD metadata URL refused: ${invalidUrl}`);
	}

	const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
	if (method !== "GET" && method !== "HEAD") {
		throw new Error(`CIMD metadata fetch only allows GET or HEAD, not ${method}`);
	}

	// `redirect: "manual"` keeps the 3xx response in our hands. Passing it
	// through to `fetch` would silently follow the redirect to an unvalidated
	// origin.
	const response = await fetch(input, { ...init, method, redirect: "manual" });
	if (REFUSED_REDIRECT_STATUSES.has(response.status)) {
		throw new Error(`CIMD metadata URL redirected (${response.status}); redirects are not allowed`);
	}

	// 304 Not Modified is the expected answer to an If-None-Match revalidation,
	// so it goes back to the plugin unchanged.
	return response;
}
