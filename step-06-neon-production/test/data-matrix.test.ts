import { env } from "cloudflare:workers";
import { Client } from "pg";
import { expect, it } from "vite-plus/test";
import { testTenantBypass } from "../src/db.ts";
import { businessQueries, QUESTION_SQL } from "../src/server.ts";
import { callTool, OTHERS, OTHER_ORDER, textOf } from "./helpers.ts";

const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;
const OTHER_MARKERS = ["Secret Customer", "Secret Category", "Secret Widget", "secret@other.test", OTHER_ORDER];

/** A static check: row-level security hides a missing filter, so read the SQL. */
function checkQueries(): void {
	for (const [name, sql] of Object.entries(businessQueries())) {
		// An INSERT names org_id as a column and uses $1 as its value. Every
		// other query must compare org_id with the company parameter; an
		// org_id appearing only in a JOIN is not a tenant filter.
		if (/insert\s+into/i.test(sql)) {
			expect(sql, `${name} must mention org_id`).toContain("org_id");
			expect(sql, `${name} must use the company parameter`).toContain("$1");
		} else {
			expect(sql, `${name} must filter org_id by the company parameter`)
				.toMatch(/org_id\s*=\s*\$1/);
		}
	}
}

/**
 * Act as one company against every business table and every tool. Anything
 * belonging to the other company must be invisible.
 */
async function matrix(): Promise<void> {
	const url = env.TEST_DATABASE_URL;
	if (!url) throw new Error("TEST_DATABASE_URL is missing: run setup-connector for test.");
	const client = new Client({ connectionString: url });
	client.on("error", () => {});
	await client.connect();
	try {
		await client.query("begin");
		try {
			await client.query("select set_config('app.tenant_id', $1, true)", ["demo"]);
			for (const table of TABLES) {
				const { rows } = await client.query<{ count: string }>(
					`select count(*)::text as count from sales.${table} where org_id = $1`, [OTHERS.orgId],
				);
				expect(rows[0]?.count, `${table} must hold no other company's rows for us`).toBe("0");
			}
			const own = await client.query<{ count: string }>(
				"select count(*)::text as count from sales.orders where org_id = $1", ["demo"],
			);
			expect(Number(own.rows[0]?.count)).toBeGreaterThan(0);
			await client.query("commit");

			// WITH CHECK must refuse a write for another company even when the
			// tool is wrong. A policy of WITH CHECK (true) would let it through.
			await client.query("begin");
			let crossCompanyWriteSucceeded = false;
			try {
				await client.query("select set_config('app.tenant_id', $1, true)", ["demo"]);
				await client.query(`insert into sales.customers
					(org_id, customer_email, customer_name, customer_city)
					values ($1, $2, 'Probe', 'Multan')`, [OTHERS.orgId, `probe-${crypto.randomUUID()}@other.test`]);
				crossCompanyWriteSucceeded = true;
			} catch {
				// Expected: the policy refuses the row.
			} finally {
				await client.query("rollback");
			}
			expect(crossCompanyWriteSucceeded).toBe(false);
		} catch (error) {
			await client.query("rollback");
			throw error;
		}
	} finally {
		await client.end().catch(() => {});
	}

	const orders = await callTool(1, "list_orders", { limit: 20 });
	expect(orders.isError).toBeUndefined();
	const rows = (orders.structuredContent as { orders: Array<{ orderId: string; customerEmail: string }> }).orders;
	expect(rows.length).toBeGreaterThan(0);
	for (const marker of OTHER_MARKERS) expect(textOf(orders)).not.toContain(marker);

	for (const groupBy of ["month", "product", "customer"] as const) {
		const summary = await callTool(2, "get_sales_summary", { groupBy });
		expect(summary.isError).toBeUndefined();
		for (const marker of OTHER_MARKERS) expect(textOf(summary)).not.toContain(marker);
	}
	for (const question of ["monthly_revenue", "top_products", "best_customers", "order_count"] as const) {
		const answer = await callTool(3, "answer_business_question", { question });
		expect(answer.isError).toBeUndefined();
		for (const marker of OTHER_MARKERS) expect(textOf(answer)).not.toContain(marker);
		const comparison = await callTool(4, "compare_designs", { question });
		expect(comparison.isError).toBeUndefined();
		for (const marker of OTHER_MARKERS) expect(textOf(comparison)).not.toContain(marker);
	}
	const other = await callTool(5, "get_order", { orderId: OTHER_ORDER });
	expect(other.isError).toBe(true);
	expect(textOf(other)).toBe("Order not found.");
}

it("every business query filters by the token's org_id", () => {
	checkQueries();
});

it("the data matrix finds no other company's rows in any table or tool", async () => {
	await matrix();
}, 60000);

it("the matrix catches a query that escaped forTenant", async () => {
	// Runs the full matrix twice (planted bug, then restored), so it needs more
	// than the shared timeout.
	testTenantBypass.enabled = true;
	try {
		let caught = false;
		try {
			await matrix();
		} catch {
			caught = true;
		}
		expect(caught).toBe(true);
	} finally {
		// Put the bug back the way it was before any later test runs.
		testTenantBypass.enabled = false;
	}
	await matrix();
}, 60000);

it("the matrix cannot catch a missing org_id, but the query check can", async () => {
	const original = QUESTION_SQL.monthly_revenue.normalized;
	// Keep the $1 parameter so the query still runs; only drop the org_id test.
	QUESTION_SQL.monthly_revenue.normalized = original.replace("where i.org_id = $1", "where $1 = $1");
	try {
		// Row-level security still hides the other company, so the matrix passes.
		await matrix();
		let caught = false;
		try {
			checkQueries();
		} catch {
			caught = true;
		}
		expect(caught).toBe(true);
	} finally {
		QUESTION_SQL.monthly_revenue.normalized = original;
	}
	checkQueries();
}, 60000);
