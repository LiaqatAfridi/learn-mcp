import { Client } from "pg";
import type { ServerIdentity } from "./identity.ts";

// One Client per tool call. A Worker can answer two requests in different
// isolates, so a module-level connection would outlive the request and mix
// tenants. The connection string comes from the binding chosen by the tenant
// router; it is never printed or logged.
export type NeonEnv = {
	HYPERDRIVE?: { connectionString: string };
	ENTERPRISE_HYPERDRIVE?: { connectionString: string };
};

/** Strip a connection string if a driver error happens to carry one. */
export function redactDbError(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");
}

function onClientError(error: unknown): void {
	const code = (error as { code?: unknown } | null)?.code;
	// An 'error' event with no listener crashes the whole request. Log a stable
	// code plus a redacted message, so a dropped connection is visible but the
	// connection string never is.
	console.error(
		"Neon pg client error (connection dropped):",
		typeof code === "string" ? code : "unknown",
		redactDbError(error),
	);
}

/** The one place that turns a verified tier into a database connection. An
 * unknown tier or a missing binding throws: there is deliberately no fallback
 * to the shared database. Tools never see the tier or the binding name. */
export function connectionForTier(env: NeonEnv, tier: unknown): string {
	if (tier !== "shared" && tier !== "enterprise") {
		throw new Error("Unknown tenant tier: refusing to choose a database.");
	}
	const binding = tier === "enterprise" ? env.ENTERPRISE_HYPERDRIVE : env.HYPERDRIVE;
	if (!binding?.connectionString) {
		throw new Error(`Missing ${tier === "enterprise" ? "ENTERPRISE_HYPERDRIVE" : "HYPERDRIVE"} binding.`);
	}
	return binding.connectionString;
}

/** Open a Hyperdrive-backed Neon connection for one call and always close it. */
export async function withNeonClient<T>(
	connectionString: string,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	const client = new Client({ connectionString });
	client.on("error", onClientError);
	await client.connect();
	try {
		return await run(client);
	} finally {
		// The listener already logged a drop; closing twice must not turn a
		// recoverable tool error into an unhandled one.
		await client.end().catch(() => {});
	}
}

export type TenantContext = {
	env: NeonEnv;
	identity: ServerIdentity;
};

/**
 * The only way a tool reaches business data. It asks the router for this
 * company's database, opens one transaction, sets the company from the
 * verified token as a parameter with `true` (transaction scope, never session
 * scope), runs the tool's queries, then commits. RLS policies use the same
 * setting, so a query outside this helper sees nothing.
 */
export async function forTenant<T>(
	ctx: TenantContext,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	if (!ctx.identity.orgId) throw new Error("No verified company for this call.");
	const connectionString = connectionForTier(ctx.env, ctx.identity.tier);
	// Tenant-scoped attribution line for `cf observability tail`. No connection
	// string, user id or row is logged; only the company and its routed tier.
	console.info(`org:${ctx.identity.orgId}: routed to ${ctx.identity.tier} database`);
	return withNeonClient(connectionString, async (client) => {
		await client.query("begin");
		try {
			if (!testTenantBypass.enabled) {
				await client.query("select set_config('app.tenant_id', $1, true)", [ctx.identity.orgId]);
			}
			const result = await run(client);
			await client.query("commit");
			return result;
		} catch (error) {
			await client.query("rollback");
			throw error;
		}
	});
}

/**
 * Test seam: when true, forTenant deliberately skips set_config so a test can
 * prove the data matrix catches a query that has escaped the tenant helper.
 * Never enabled by a deployed Worker.
 */
export const testTenantBypass = { enabled: false };
