import { Client } from "pg";
import { ownerUrlFor, redact, type Target } from "./target.ts";

// Read-only proof of which company's rows reached which database. Owner URLs
// come from the git-ignored secret files; nothing here prints a connection
// string, and no data is modified.
const DATABASES: Array<{ target: Target; label: string; hyperdrive: string }> = [
	{
		target: "step-08",
		label: "step-08 (shared tier)",
		hyperdrive: "3612a7f075654732a822f1cf64b68bfb",
	},
	{
		target: "step-08-enterprise",
		label: "step-08-enterprise (dedicated tier)",
		hyperdrive: "930f4a0f5c604c95908a9feb7197841d",
	},
];

// The two step-08 test companies, seeded with `npm run db:seed`.
const ORGS = [
	"step08-shared-co-test", // Stockroom Shared Co
	"step08-enterprise-co-test", // Stockroom Enterprise Co
];

async function main(): Promise<void> {
	for (const db of DATABASES) {
		const client = new Client({ connectionString: ownerUrlFor(db.target) });
		client.on("error", (error) => {
			console.error("show-tenants client error:", redact(error));
		});
		await client.connect();
		try {
			const { rows } = await client.query<{
				org_id: string; orders: string; first_order: string | null; last_order: string | null;
			}>(
				`select org_id, count(*)::text as orders, min(order_id) as first_order, max(order_id) as last_order
				 from sales.orders where org_id = any($1::text[]) group by org_id order by org_id`,
				[ORGS],
			);
			console.log(`${db.label} — Hyperdrive ${db.hyperdrive}`);
			if (rows.length === 0) console.log("  (no rows for the seeded companies)");
			for (const row of rows) {
				console.log(
					`  ${row.org_id}: ${row.orders} order(s), ${row.first_order} … ${row.last_order}`,
				);
			}
		} finally {
			await client.end().catch(() => {});
		}
	}
}

main().catch((error) => {
	console.error("show-tenants failed:", redact(error));
	process.exitCode = 1;
});
