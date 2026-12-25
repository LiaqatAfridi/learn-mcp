import { env } from "cloudflare:workers";
import { Client } from "pg";
import { expect, it } from "vite-plus/test";
import { callTool, OURS, OTHER_ORDER, textOf, type ToolResult } from "./helpers.ts";

const TABLES = [
	"customers", "categories", "products", "orders", "order_items",
	"policy_documents", "policy_passages",
] as const;

async function withTestClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
	const url = env.TEST_DATABASE_URL;
	if (!url) throw new Error("TEST_DATABASE_URL is missing: run setup-connector for test.");
	const client = new Client({ connectionString: url });
	client.on("error", () => {});
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end().catch(() => {});
	}
}

function asObject(result: ToolResult): Record<string, any> {
	return (result.structuredContent ?? {}) as Record<string, any>;
}

it("list_orders pages and puts the full page in the text content", async () => {
	const first = await callTool(1, "list_orders", { limit: 2 });
	expect(first.isError).toBeUndefined();
	const page = asObject(first).orders as Array<Record<string, any>>;
	expect(page.length).toBe(2);
	expect(asObject(first).hasMore).toBe(true);
	expect(typeof asObject(first).nextCursor).toBe("string");
	expect(textOf(first)).toContain(JSON.stringify(page));

	const cursor = asObject(first).nextCursor as string;
	const second = await callTool(2, "list_orders", { limit: 2, cursor });
	expect(second.isError).toBeUndefined();
	const next = asObject(second).orders as Array<Record<string, any>>;
	expect(next.length).toBeGreaterThan(0);
	const firstIds = page.map((row) => row.orderId);
	expect(next.every((row) => !firstIds.includes(row.orderId))).toBe(true);
});

it("get_sales_summary returns grouped totals and the full table in text", async () => {
	const result = await callTool(3, "get_sales_summary", { groupBy: "month" });
	expect(result.isError).toBeUndefined();
	const rows = asObject(result).rows as Array<Record<string, string | null>>;
	expect(rows.length).toBeGreaterThan(0);
	expect(Number(asObject(result).total)).toBeGreaterThan(0);
	expect(textOf(result)).toContain(JSON.stringify(rows));
});

it("create_order writes the header and lines with the catalogue price copied", async () => {
	const sample = await callTool(4, "list_orders", { limit: 1 });
	const first = (asObject(sample).orders as Array<Record<string, any>>)[0];
	expect(first).toBeDefined();
	const orderId = `SO-TEST-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
	const result = await callTool(5, "create_order", {
		orderId,
		orderDate: "2026-12-01",
		customerEmail: first.customerEmail as string,
		items: [{ productName: first.items[0].productName as string, quantity: 2 }],
	});
	expect(result.isError).toBeUndefined();
	const created = asObject(result).order as Record<string, any>;
	expect(created.orderId).toBe(orderId);
	expect(created.items).toHaveLength(1);
	expect(created.items[0].quantity).toBe(2);
	expect(Number(created.items[0].unitPrice)).toBeGreaterThan(0);
	expect(textOf(result)).toContain(orderId);

	const read = await callTool(6, "get_order", { orderId });
	expect(read.isError).toBeUndefined();
	expect((asObject(read).order as Record<string, any>).items).toHaveLength(1);
});

it("create_order rolls the whole order back when a product is unknown", async () => {
	const sample = await callTool(7, "list_orders", { limit: 1 });
	const first = (asObject(sample).orders as Array<Record<string, any>>)[0];
	const orderId = `SO-TEST-FAIL-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
	const result = await callTool(8, "create_order", {
		orderId,
		orderDate: "2026-12-01",
		customerEmail: first.customerEmail as string,
		items: [
			{ productName: first.items[0].productName as string, quantity: 1 },
			{ productName: "NO-SUCH-PRODUCT-TEST", quantity: 1 },
		],
	});
	expect(result.isError).toBe(true);
	expect(textOf(result)).toContain("NO-SUCH-PRODUCT-TEST");

	const after = await callTool(9, "get_order", { orderId });
	expect(after.isError).toBe(true);
	expect(textOf(after)).toBe("Order not found.");
});

it("create_order returns a recoverable error for invalid input", async () => {
	const result = await callTool(10, "create_order", {
		orderId: "SO-TEST-INVALID",
		orderDate: "2026-12-01",
		customerEmail: "not-an-email",
		items: [{ productName: "Basmati", quantity: 1 }],
	});
	expect(result.isError).toBe(true);
	expect(textOf(result).length).toBeGreaterThan(0);
});

it("get_order gives the same not-found answer for missing and other-company rows", async () => {
	const missing = await callTool(11, "get_order", { orderId: "SO-DOES-NOT-EXIST" });
	const other = await callTool(12, "get_order", { orderId: OTHER_ORDER });
	expect(missing.isError).toBe(true);
	expect(other.isError).toBe(true);
	expect(textOf(other)).toBe(textOf(missing));
});

it("every business table is forced under a tenant policy with USING and WITH CHECK", async () => {
	const rows = await withTestClient(async (client) => {
		const { rows } = await client.query<{
			relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean;
			policyname: string | null; using_expr: string | null; check_expr: string | null;
		}>(`
			select c.relname, c.relrowsecurity, c.relforcerowsecurity,
				p.policyname, p.qual::text as using_expr,
				p.with_check::text as check_expr
			from pg_class c
			join pg_namespace n on n.oid = c.relnamespace
			left join pg_policies p on p.schemaname = n.nspname and p.tablename = c.relname
			where n.nspname = 'sales' and c.relkind = 'r'`);
		return rows;
	});
	expect(rows).toHaveLength(TABLES.length);
	for (const row of rows) {
		expect(TABLES).toContain(row.relname);
		expect(row.relrowsecurity).toBe(true);
		expect(row.relforcerowsecurity).toBe(true);
		expect(row.policyname).toBeTruthy();
		expect(row.using_expr).toContain("current_setting");
		expect(row.check_expr).toContain("current_setting");
	}
});

it("the connector cannot reach a security-definer function, a view or TRUNCATE", async () => {
	const result = await withTestClient(async (client) => {
		const definer = await client.query<{ count: string }>(`
			select count(*)::text as count from pg_proc p
			join pg_namespace n on n.oid = p.pronamespace
			where p.prosecdef and n.nspname in ('sales', 'staging')`);
		const views = await client.query<{ count: string }>(`
			select count(*)::text as count from pg_class c
			join pg_namespace n on n.oid = c.relnamespace
			where n.nspname in ('sales', 'staging') and c.relkind in ('v', 'm')`);
		const truncates = await client.query<{ table_name: string; can_truncate: boolean }>(`
			select c.relname as table_name,
				has_table_privilege('learn_mcp_connector', c.oid, 'TRUNCATE') as can_truncate
			from pg_class c join pg_namespace n on n.oid = c.relnamespace
			where n.nspname = 'sales' and c.relkind = 'r'`);
		return { definer: definer.rows[0]?.count, views: views.rows[0]?.count, truncates: truncates.rows };
	});
	expect(result.definer).toBe("0");
	expect(result.views).toBe("0");
	expect(result.truncates).toHaveLength(TABLES.length);
	expect(result.truncates.every((row) => row.can_truncate === false)).toBe(true);
});
