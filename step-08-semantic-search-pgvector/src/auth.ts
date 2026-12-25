import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { getOrgAdapter } from "better-auth/plugins/organization";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { cimdFetchClientMetadataResource } from "./cimd-fetcher.ts";
import type { ServerIdentity, Tier } from "./identity.ts";

/** The public URL of the deployed Worker. Local development can override it
 * with BETTER_AUTH_URL (http://localhost:... only) in .dev.vars. */
export const DEPLOYED_BASE_URL = "https://learn-mcp-step-08.liaqat-mcp.workers.dev";
const RESOURCE_URL = `${DEPLOYED_BASE_URL}/mcp`;
export { RESOURCE_URL as RESOURCE_URL_FOR_AUTH };

/** Secrets and bindings exist only on the per-request `env` on Workers.
 * Declared explicitly (not via the global Env) to avoid a type cycle between
 * cloudflare.config.ts, the Worker entrypoint and this module. */
export type AuthEnv = {
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
	AUTH_DB: D1Database;
};

function missingConfig(env: AuthEnv): string | undefined {
	if (!env.BETTER_AUTH_SECRET) return "BETTER_AUTH_SECRET is missing";
	if (!env.AUTH_DB) return "AUTH_DB is missing";
	return undefined;
}

/** The deployed Worker always uses its https URL. A plain-http override is
 * allowed only for localhost development. */
export function resolveBaseURL(env: AuthEnv): string {
	const override = env.BETTER_AUTH_URL;
	if (!override) return DEPLOYED_BASE_URL;
	const url = new URL(override);
	if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
		throw new Error("BETTER_AUTH_URL may use http only on localhost; the deployed Worker must use https");
	}
	return url.href.replace(/\/$/, "");
}

/** Localhost origins are trusted only when the configured base URL is itself
 * a localhost http URL. The deployed Worker trusts only its own https URL. */
function trustedOriginsFor(baseURL: string): string[] {
	const origins = [baseURL];
	const local = new URL(baseURL);
	if (local.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(local.hostname)) {
		origins.push("http://localhost:5173", "http://127.0.0.1:5173");
	}
	return origins;
}

export const organizationOptions = {
	creatorRole: "admin",
	organizationCreation: { enabled: true },
};

/** Build the configured Better Auth instance. Kept in a function so its exact
 * inferred type (including plugin context) flows to every consumer. */
function buildAuth(env: AuthEnv, baseURL: string, secret: string) {
	return betterAuth({
		baseURL,
		secret,
		trustedOrigins: trustedOriginsFor(baseURL),
		// Better Auth natively accepts a Cloudflare D1 binding.
		database: env.AUTH_DB,
		// Disable the JWT plugin's own token route so clients use /oauth2/token.
		disabledPaths: ["/token"],
		emailAndPassword: { enabled: true, minPasswordLength: 8 },
		databaseHooks: {
			session: {
				create: {
					// Every first sign-in gets a personal company; the creator role
					// is admin, and the session is set to that company so consent
					// and token claims use it without a company-picker page.
					after: async (session, context) => {
						if (!context) return;
						const adapter = getOrgAdapter(context.context, organizationOptions);
						const existing = await context.context.adapter.findMany<{
							id: string;
							organizationId: string;
						}>({
							model: "member",
							where: [{ field: "userId", value: session.userId }],
							limit: 1,
						});
						if (existing.length > 0) {
							// Existing users: a fresh session has no active company,
							// so re-select their company for this session.
							if (!session.activeOrganizationId) {
								await adapter.setActiveOrganization(
									session.token,
									existing[0].organizationId,
									context,
								);
							}
							return;
						}
						const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
						const org = await adapter.createOrganization({
							organization: {
								name: "My Company",
								slug: `personal-${suffix}`,
								createdAt: new Date(),
							},
						});
						await adapter.createMember({
							userId: session.userId,
							organizationId: org.id,
							role: "admin",
							createdAt: new Date(),
						});
						await adapter.setActiveOrganization(session.token, org.id, context);
					},
				},
			},
		},
		plugins: [
			jwt({ disableSettingJwtHeader: true }),
			organization(organizationOptions),
			mcp({
				resource: RESOURCE_URL,
				loginPage: "/login",
				consentPage: "/consent",
				// Tenant claims come from the consent reference (the active
				// company) and the verified user, never from client input.
				customAccessTokenClaims: (info: {
					user?: { id?: string } | null;
					referenceId?: string;
				}) => ({
					orgId: info.referenceId ?? "",
					userId: info.user?.id ?? "",
				}),
				// No company picker: the personal company is set active on the
				// session at sign-in, so consent is scoped to it.
				postLogin: {
					// Required by the plugin even though shouldRedirect is false.
					page: "/login",
					consentReferenceId: (info: { session: Record<string, unknown> }) =>
						typeof info.session?.activeOrganizationId === "string"
							? info.session.activeOrganizationId
							: "",
					shouldRedirect: () => false,
				},
			}),
			cimd({
				fetchClientMetadataResource: cimdFetchClientMetadataResource,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
		disableDynamicClientRegistration: true,
	});
}

/** The exact type of the auth instance this step builds. */
export type AppAuth = ReturnType<typeof buildAuth>;

let cached: { key: string; auth: AppAuth } | undefined;

/**
 * Build Better Auth from this request's env. No default secret and no fallback
 * database: a missing binding throws and callers turn it into a 500.
 */
export function createAuth(env: AuthEnv): AppAuth {
	const missing = missingConfig(env);
	if (missing) throw new Error(`Better Auth configuration error: ${missing}`);

	const baseURL = resolveBaseURL(env);
	const secret = env.BETTER_AUTH_SECRET as string;
	const key = `${baseURL}\u0000${secret}`;
	if (cached?.key === key) return cached.auth;

	const auth = buildAuth(env, baseURL, secret);
	cached = { key, auth };
	return auth;
}

/**
 * Re-read the caller's current membership from D1 through Better Auth's
 * adapter on every request. A member removed or demoted after token issuance
 * loses access on the next call.
 */
export async function loadVerifiedIdentity(
	auth: AppAuth,
	claims: { sub?: unknown; orgId?: unknown },
	db: D1Database,
): Promise<ServerIdentity | undefined> {
	if (typeof claims.sub !== "string" || !claims.sub) return undefined;
	const context = await auth.$context;
	const where: Array<{ field: string; value: string }> = [
		{ field: "userId", value: claims.sub },
	];
	if (typeof claims.orgId === "string" && claims.orgId) {
		where.push({ field: "organizationId", value: claims.orgId });
	}
	const member = await context.adapter.findOne<{ organizationId: string; role: string }>({
		model: "member",
		where,
	});
	if (!member) return undefined;
	// The tenant row decides the isolation tier. A company with no row, or with
	// an unknown tier, fails closed here: tools never guess a database.
	// The tenants table is ours, not part of Better Auth's schema: read it
	// through D1 directly rather than the plugin adapter.
	const tenant = await db.prepare("select tier from tenants where org_id = ?")
		.bind(member.organizationId).first<{ tier: string }>();
	// Do not refuse the connection here. A user with several companies may
	// have an active organization with no tenancy row; they must still be able
	// to connect and list companies so they can pick a usable one. Every tool
	// that would touch that company's data refuses instead, and shared tier is
	// never assumed.
	let tier: Tier | undefined;
	let tenancyError: string | undefined;
	if (!tenant) {
		tenancyError = "this company has no tenancy record; shared tier is never assumed";
	} else if (tenant.tier !== "shared" && tenant.tier !== "enterprise") {
		tenancyError = "this company has an unknown isolation tier";
	} else {
		tier = tenant.tier;
	}
	return {
		userId: claims.sub,
		orgId: member.organizationId,
		role: member.role,
		tier,
		tenancyError,
	};
}

/** All companies the signed-in user currently belongs to, with each one's
 * tier. Used by list_my_companies; the caller still must reconnect to work in
 * a different company, because a token speaks for one company for its life. */
export async function listMemberships(
	auth: AppAuth,
	userId: string,
	db: D1Database,
): Promise<Array<{ orgId: string; name: string; role: string; tier: string; available: boolean }>> {
	const context = await auth.$context;
	const members = await context.adapter.findMany<{
		organizationId: string;
		role: string;
	}>({ model: "member", where: [{ field: "userId", value: userId }] });
	const result: Array<{ orgId: string; name: string; role: string; tier: string; available: boolean }> = [];
	for (const member of members) {
		const org = await context.adapter.findOne<{ id: string; name: string }>({
			model: "organization",
			where: [{ field: "id", value: member.organizationId }],
		});
		const tenant = await db.prepare("select tier from tenants where org_id = ?")
			.bind(member.organizationId).first<{ tier: string }>();
		if (!org) continue;
		// Show the company even when it cannot be used, so an attempt to select
		// it gets the explicit refusal below rather than a silent fallback.
		result.push({
			orgId: org.id,
			name: org.name,
			role: member.role,
			tier: tenant ? tenant.tier : "unavailable",
			available: Boolean(tenant),
		});
	}
	return result;
}

/** The verified user row, needed to check that an invitation belongs to the
 * signed-in person before accepting it. */
export async function verifiedUser(
	auth: AppAuth,
	userId: string,
): Promise<{
	id: string;
	email: string;
	emailVerified: unknown;
	name: string;
	image?: string | null;
	createdAt: unknown;
	updatedAt: unknown;
} | undefined> {
	const context = await auth.$context;
	return (await context.adapter.findOne<{
		id: string;
		email: string;
		emailVerified: unknown;
		name: string;
		image?: string | null;
		createdAt: unknown;
		updatedAt: unknown;
	}>({
		model: "user",
		where: [{ field: "id", value: userId }],
	})) ?? undefined;
}

/** Used by both route handlers when env is misconfigured. */
export function authUnavailableResponse(reason: string): Response {
	console.error(`Better Auth unavailable: ${reason}`);
	return new Response("Internal Server Error: authentication is not configured", { status: 500 });
}

export { cimdFetchClientMetadataResource };
