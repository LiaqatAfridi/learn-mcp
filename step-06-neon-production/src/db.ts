import { Client } from "pg";
import type { ServerIdentity } from "./identity.ts";

// One Client per tool call. A Worker can answer two requests in different
// isolates, so a module-level connection would outlive the request and mix
// tenants. The connection string comes from the Hyperdrive binding; it is
// never printed or logged.
export type NeonEnv = { HYPERDRIVE: { connectionString: string } };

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

/** Open a Hyperdrive-backed Neon connection for one call and always close it. */
export async function withNeonClient<T>(
	env: NeonEnv,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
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
 * The only way a tool reaches business data. It opens one transaction, sets
 * the company from the verified token as a parameter with `true` (transaction
 * scope, never session scope), runs the tool's queries, then commits. RLS
 * policies use the same setting, so a query outside this helper sees nothing.
 */
export async function forTenant<T>(
	ctx: TenantContext,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	if (!ctx.identity.orgId) throw new Error("No verified company for this call.");
	return withNeonClient(ctx.env, async (client) => {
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
