import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, expect, it } from "vite-plus/test";
import { handler } from "../src/handler.ts";

// Real Neon test branch, no mocks. The migration SQL is inlined by Vite so the
// suite can apply exactly the same files the project uses.
const migrationFiles = import.meta.glob<string>("../db/migrations/*.sql", {
	eager: true,
	query: "?raw",
	import: "default",
});

const OURS = { orgId: "demo", userId: "user-demo", role: "member", tier: "shared" as const };
const OTHERS = { orgId: "org-other-test", userId: "user-other", role: "member", tier: "shared" as const };
const MCP_URL = "https://example.com/mcp";

const redact = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");

let testUrl: string;

function authOptions(identity: typeof OURS) {
	return {
		authInfo: {
			token: "fake-verified-token",
			clientId: "fake-client",
			scopes: ["mcp:read"],
			extra: identity,
		},
	};
}

type Row = { label: string | null; value: string };
type ToolCallResult = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

async function callDbTool(
	id: number,
	name: string,
	args: Record<string, unknown>,
	identity: typeof OURS,
): Promise<ToolCallResult> {
	const response = await handler.fetch(
		new Request(MCP_URL, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
		}),
		{ ...authOptions(identity), databaseUrl: testUrl },
	);
	expect(response.status).toBe(200);
	const body = await response.text();
	const contentType = response.headers.get("content-type") ?? "";
	const messages = contentType.includes("text/event-stream")
		? body
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => JSON.parse(line.replace(/^data:\s?/, "")) as { id?: number; result?: ToolCallResult })
		: [JSON.parse(body) as { id?: number; result?: ToolCallResult }];
	const message = messages.find((candidate) => candidate.id === id);
	if (!message) throw new Error(`No JSON-RPC reply with id ${id}`);
	return message.result ?? {};
}

beforeAll(async () => {
	testUrl = env.TEST_DATABASE_URL;
	if (!testUrl) throw new Error("TEST_DATABASE_URL is missing: add the Neon test branch string to .dev.vars.");

	const client = new Client({ connectionString: testUrl });
	client.on("error", () => {
		// A drop must not crash the suite; assertions on query results will fail.
	});
	await client.connect();
	try {
		// This suite connects as the restricted connector role. Migrations are
		// applied by scripts/migrate.ts with the owner URL, so DDL here would
		// fail with permission denied; only bootstrap when the table is absent.
		const { rows: tracker } = await client.query<{ name: string | null }>(
			"select to_regclass('public.schema_migrations')::text as name",
		);
		if (!tracker[0]?.name) {
			await client.query(`create table if not exists schema_migrations (
				name text primary key,
				applied_at timestamptz not null default now()
			)`);
			const { rows } = await client.query<{ name: string }>("select name from schema_migrations");
			const applied = new Set(rows.map((row) => row.name));
			for (const path of Object.keys(migrationFiles).sort()) {
				const name = path.split("/").pop() as string;
				if (applied.has(name)) continue;
				await client.query("begin");
				try {
					await client.query(migrationFiles[path]);
					await client.query("insert into schema_migrations (name) values ($1)", [name]);
					await client.query("commit");
				} catch (error) {
					await client.query("rollback");
					throw new Error(`Migration ${name} failed: ${redact(error)}`);
				}
			}
		}

		// A second company with data only the other company's token may see.
		// FORCE RLS applies to every role, so even test setup must set the owner
		// in its transaction, the same way the tools do.
		await client.query("begin");
		try {
			await client.query("select set_config('app.tenant_id', $1, true)", [OTHERS.orgId]);
			await client.query(`insert into sales.customers (org_id, customer_email, customer_name, customer_city)
				values ($1, 'secret@other.test', 'Secret Customer', 'Multan')
				on conflict (org_id, customer_email) do nothing`, [OTHERS.orgId]);
			await client.query(`insert into sales.categories (org_id, category, category_description)
				values ($1, 'Secret Category', 'Secret goods')
				on conflict (org_id, category) do nothing`, [OTHERS.orgId]);
			await client.query(`insert into sales.products (org_id, product_name, category, list_price)
				values ($1, 'Secret Widget', 'Secret Category', 999.00)
				on conflict (org_id, product_name) do nothing`, [OTHERS.orgId]);
			await client.query(`insert into sales.orders (org_id, order_id, order_date, customer_email)
				values ($1, 'SO-OTHER-1', '2026-10-10', 'secret@other.test')
				on conflict (org_id, order_id) do nothing`, [OTHERS.orgId]);
			await client.query(`insert into sales.order_items (org_id, order_id, product_name, unit_price, quantity)
				values ($1, 'SO-OTHER-1', 'Secret Widget', 999.00, 1)
				on conflict (org_id, order_id, product_name) do nothing`, [OTHERS.orgId]);
			await client.query("commit");
		} catch (error) {
			await client.query("rollback");
			throw error;
		}
	} finally {
		await client.end().catch(() => {});
	}
});

it("describe_schema returns tables, columns and keys with no sample rows", async () => {
	const result = await callDbTool(1, "describe_schema", {}, OURS);
	expect(result.isError).toBeUndefined();
	const { tables } = result.structuredContent as {
		tables: Array<{
			schema: string;
			name: string;
			columns: Array<{ name: string; primaryKey: boolean; foreignKey: boolean }>;
		}>;
	};
	expect(tables.map((table) => table.name)).toEqual(
		expect.arrayContaining(["flat_sales", "customers", "categories", "products", "orders", "order_items"]),
	);
	const customers = tables.find((table) => table.schema === "sales" && table.name === "customers");
	const orders = tables.find((table) => table.schema === "sales" && table.name === "orders");
	expect(customers?.columns.find((column) => column.name === "org_id")?.primaryKey).toBe(true);
	expect(orders?.columns.find((column) => column.name === "customer_email")?.foreignKey).toBe(true);
	const text = result.content?.[0]?.text ?? "";
	expect(text).toContain("No sample rows");
	expect(text).toContain('"name":"customers"');
	expect(text).toContain('"name":"order_items"');
	expect(text).toContain('"primaryKey":true');
	expect(text).toContain('"foreignKey":true');
	expect(text).not.toContain("Karachi Foods");
});

it("monthly_revenue returns twelve real monthly totals for our company", async () => {
	const result = await callDbTool(1, "answer_business_question", { question: "monthly_revenue" }, OURS);
	expect(result.isError).toBeUndefined();
	const rows = (result.structuredContent as { rows: Row[] }).rows;
	expect(rows).toHaveLength(12);
	expect(rows.every((row) => /^\d{4}-\d{2}$/.test(row.label ?? ""))).toBe(true);
	expect(rows.every((row) => Number(row.value) > 0)).toBe(true);
	const text = result.content?.[0]?.text ?? "";
	expect(text).toContain('"question":"monthly_revenue"');
	expect(text).toContain('"from":"2026-01-06"');
	expect(text).toContain('"to":"2026-12-14"');
	expect(text).toContain('"label":"2026-01"');
	expect(text).toContain('"label":"2026-12"');
	expect((text.match(/"label":"2026-/g) ?? []).length).toBe(12);
});

it("another company's rows never come back for our company", async () => {
	const ours = await callDbTool(1, "answer_business_question", { question: "best_customers" }, OURS);
	expect(ours.isError).toBeUndefined();
	const ourLabels = (ours.structuredContent as { rows: Row[] }).rows.map((row) => row.label);
	expect(ourLabels).toContain("Karachi Foods");
	expect(ourLabels).not.toContain("Secret Customer");
	expect(ours.content?.[0]?.text).toContain("your company only");

	const theirs = await callDbTool(2, "answer_business_question", { question: "best_customers" }, OTHERS);
	const theirLabels = (theirs.structuredContent as { rows: Row[] }).rows.map((row) => row.label);
	expect(theirLabels).toEqual(["Secret Customer"]);
	expect(theirLabels).not.toContain("Karachi Foods");
});

it("counts are scoped to the verified company, not to the whole database", async () => {
	const ours = await callDbTool(1, "answer_business_question", { question: "customer_count" }, OURS);
	const theirs = await callDbTool(2, "answer_business_question", { question: "customer_count" }, OTHERS);
	expect((ours.structuredContent as { rows: Row[] }).rows[0]?.value).toBe("4");
	expect((theirs.structuredContent as { rows: Row[] }).rows[0]?.value).toBe("1");
});

it("compare_designs reports the flat anomalies and the deliberate price copy", async () => {
	const result = await callDbTool(1, "compare_designs", { question: "monthly_revenue" }, OURS);
	expect(result.isError).toBeUndefined();
	const output = result.structuredContent as {
		flat: Row[];
		normalized: Row[];
		difference: string;
		anomalies: {
			flatMultiProductCells: number;
			normalizedMultiProductCells: number;
			flatCustomersWithTwoCities: number;
			normalizedCustomersWithTwoCities: number;
			flatProductsWithTwoPrices: number;
			normalizedProductsWithTwoPrices: number;
		};
	};
	expect(output.flat).toHaveLength(12);
	expect(output.normalized).toHaveLength(12);
	expect(output.difference).toContain("flat minus normalized");
	expect(output.anomalies.flatMultiProductCells).toBe(3);
	expect(output.anomalies.normalizedMultiProductCells).toBe(0);
	expect(output.anomalies.flatCustomersWithTwoCities).toBe(1);
	expect(output.anomalies.normalizedCustomersWithTwoCities).toBe(0);
	expect(output.anomalies.flatProductsWithTwoPrices).toBe(1);
	expect(output.anomalies.normalizedProductsWithTwoPrices).toBe(1);
	const text = result.content?.[0]?.text ?? "";
	expect(text).toContain('"question":"monthly_revenue"');
	expect(text).toContain('"flat":[');
	expect(text).toContain('"normalized":[');
	expect(text).toContain('"label":"2026-01"');
	expect((text.match(/"label":"2026-/g) ?? []).length).toBe(24);
});

it("rejects an attempt to pass SQL as a tool argument", async () => {
	let rejected = false;
	try {
		const result = await callDbTool(
			1,
			"answer_business_question",
			{ question: "monthly_revenue", sql: "select org_id from sales.customers" },
			OURS,
		);
		rejected = result.isError === true;
	} catch {
		rejected = true;
	}
	expect(rejected).toBe(true);
});
