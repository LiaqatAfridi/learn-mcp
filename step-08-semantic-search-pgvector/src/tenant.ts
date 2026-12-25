import type { ServerIdentity, Tier } from "./identity.ts";

/** The four values every request carries, all taken from the verified token
 * and re-checked against the auth database by loadVerifiedIdentity(). */
export type TenantContext = ServerIdentity & { requestId?: string };

export const TIERS = ["shared", "enterprise"] as const;

export function isTier(value: unknown): value is Tier {
	return value === "shared" || value === "enterprise";
}

/** Fail closed: a context is only usable when all four values are present. */
export function requireTenant(identity: ServerIdentity): TenantContext {
	if (!identity.orgId || !identity.userId || !identity.role || !isTier(identity.tier)) {
		throw new Error("Incomplete tenant context: expected verified orgId, userId, role and tier.");
	}
	return {
		orgId: identity.orgId,
		userId: identity.userId,
		role: identity.role,
		tier: identity.tier,
		requestId: identity.requestId,
	};
}

/** KV keys, cache entries and log fields start with the company. */
export function tenantKey(identity: ServerIdentity, ...parts: string[]): string {
	if (!identity.orgId) throw new Error("No verified company for this call.");
	return ["org", identity.orgId, ...parts].join(":");
}

/** Durable Object names: one per user, or one for the whole company. */
export function tenantObjectName(
	identity: ServerIdentity,
	scope: "company" | "user",
	...parts: string[]
): string {
	if (!identity.orgId) throw new Error("No verified company for this call.");
	const base = ["org", identity.orgId];
	if (scope === "user") {
		if (!identity.userId) throw new Error("No verified user for this call.");
		base.push("user", identity.userId);
	}
	return [...base, ...parts].join(":");
}

/** Carried by every queue message, Workflow run, task and event. Handlers
 * re-check the user's current membership and role before acting on it. */
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export function tenantEnvelope(identity: ServerIdentity, requestId: string): TenantEnvelope {
	if (!identity.orgId || !identity.userId) {
		throw new Error("No verified company and user for this call.");
	}
	return { orgId: identity.orgId, userId: identity.userId, requestId };
}
