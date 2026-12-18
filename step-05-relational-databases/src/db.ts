import { Client } from "pg";

// One Client per call. A Worker can answer two requests in different isolates,
// so a module-level connection would outlive the request and mix tenants. The
// connection string stays in the binding; it is never printed or logged.
export type NeonEnv = { DATABASE_URL: string };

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

/** Open a Neon connection for one call and always close it, even on error. */
export async function withNeonClient<T>(
	env: NeonEnv,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	const client = new Client({ connectionString: env.DATABASE_URL });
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
