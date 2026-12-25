import { env } from "cloudflare:workers";
import { Client } from "pg";
import { expect, it } from "vite-plus/test";

// The connector role must never be able to skip row-level security. Roles made
// in the Neon console join neon_superuser and get BYPASSRLS, which this test
// catches; the role used by the Worker is made in SQL instead.
const redact = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");

it("learn_mcp_connector does not have BYPASSRLS", async () => {
	const url = env.TEST_DATABASE_URL;
	if (!url) throw new Error("TEST_DATABASE_URL is missing: run scripts/setup-connector.ts for test.");

	const client = new Client({ connectionString: url });
	client.on("error", () => {
		// Let the assertion report the failure instead of an unhandled error event.
	});
	await client.connect();
	try {
		const { rows } = await client.query<{ rolbypassrls: boolean }>(
			"select rolbypassrls from pg_catalog.pg_roles where rolname = 'learn_mcp_connector'",
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.rolbypassrls).toBe(false);
	} catch (error) {
		throw new Error(`Connector role check failed: ${redact(error)}`);
	} finally {
		await client.end().catch(() => {});
	}
});
