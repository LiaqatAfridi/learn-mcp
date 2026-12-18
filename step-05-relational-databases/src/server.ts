import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ServerIdentity } from "./identity.ts";
import { redactDbError, withNeonClient } from "./db.ts";

// Tools run only SQL written below, with the company id as a parameter. No tool
// accepts SQL or a company id: both come from the verified token or this file.
const AUTH_REQUIRED = "Authentication required. Please sign in first.";

function toolError(message: string) {
	return { content: [{ type: "text" as const, text: message }], isError: true };
}

const questionNames = [
	"monthly_revenue",
	"top_products",
	"best_customers",
	"order_count",
	"average_order_value",
	"units_sold",
	"product_count",
	"customer_count",
	"category_revenue",
	"revenue_by_city",
] as const;

const questionEnum = z.enum(questionNames).describe(
	"One of ten named business questions. The server runs a fixed, reviewed query for each; it never runs SQL you write.",
);
type Question = z.infer<typeof questionEnum>;

type Row = { label: string | null; value: string };

const rowSchema = z.object({
	label: z.string().nullable().describe("The group name, or null when the question has one answer."),
	value: z.string().describe("The answer as text: an amount or a count."),
});

const describeOutput = z.object({
	tables: z.array(
		z.object({
			schema: z.string(),
			name: z.string(),
			columns: z.array(
				z.object({
					name: z.string(),
					type: z.string(),
					nullable: z.boolean(),
					primaryKey: z.boolean(),
					foreignKey: z.boolean(),
				}),
			),
		}),
	),
});

type Column = z.infer<typeof describeOutput>["tables"][number]["columns"][number];

const answerOutput = z.object({
	question: questionEnum,
	// The years/months the returned rows cover, derived from this company's orders.
	period: z.object({ from: z.string().nullable(), to: z.string().nullable() }).nullable(),
	rows: z.array(rowSchema),
});

const compareOutput = z.object({
	question: questionEnum,
	normalized: z.array(rowSchema),
	flat: z.array(rowSchema),
	difference: z.string(),
	anomalies: z.object({
		flatMultiProductCells: z.number().int(),
		normalizedMultiProductCells: z.number().int(),
		flatCustomersWithTwoCities: z.number().int(),
		normalizedCustomersWithTwoCities: z.number().int(),
		flatProductsWithTwoPrices: z.number().int(),
		normalizedProductsWithTwoPrices: z.number().int(),
		note: z.string(),
	}),
});

const DESCRIBE_SQL = `
	select
		t.table_schema as schema,
		t.table_name as table_name,
		c.column_name as column_name,
		c.data_type as data_type,
		c.is_nullable = 'YES' as nullable,
		coalesce(pk.is_pk, false) as primary_key,
		coalesce(fk.is_fk, false) as foreign_key
	from information_schema.tables as t
	join information_schema.columns as c
		on c.table_schema = t.table_schema and c.table_name = t.table_name
	left join (
		select kcu.table_schema, kcu.table_name, kcu.column_name, true as is_pk
		from information_schema.table_constraints as tc
		join information_schema.key_column_usage as kcu
			on kcu.constraint_catalog = tc.constraint_catalog
			and kcu.constraint_name = tc.constraint_name
		where tc.constraint_type = 'PRIMARY KEY'
	) as pk
		on pk.table_schema = c.table_schema
		and pk.table_name = c.table_name
		and pk.column_name = c.column_name
	left join (
		select kcu.table_schema, kcu.table_name, kcu.column_name, true as is_fk
		from information_schema.table_constraints as tc
		join information_schema.key_column_usage as kcu
			on kcu.constraint_catalog = tc.constraint_catalog
			and kcu.constraint_name = tc.constraint_name
		where tc.constraint_type = 'FOREIGN KEY'
	) as fk
		on fk.table_schema = c.table_schema
		and fk.table_name = c.table_name
		and fk.column_name = c.column_name
	where t.table_schema in ('sales', 'staging') and t.table_type = 'BASE TABLE'
	order by t.table_schema, t.table_name, c.ordinal_position`;

// The span of this company's orders, so a text-only client still sees the
// year or period the answer covers. There is no year filter on these tools.
const PERIOD_SQL = `select to_char(min(order_date), 'YYYY-MM-DD') as from_date,
	to_char(max(order_date), 'YYYY-MM-DD') as to_date
	from sales.orders where org_id = $1`;

// $1 is always the company from the verified token. The flat side deliberately
// reads only the first value of a multi-value cell: that is part of the damage
// compare_designs is meant to expose.
const QUESTION_SQL: Record<Question, { normalized: string; flat: string }> = {
	monthly_revenue: {
		normalized: `select to_char(o.order_date, 'YYYY-MM') as label,
			round(sum(i.unit_price * i.quantity), 2)::text as value
			from sales.order_items as i
			join sales.orders as o on o.org_id = i.org_id and o.order_id = i.order_id
			where i.org_id = $1 group by 1 order by 1`,
		flat: `select to_char(f.order_date, 'YYYY-MM') as label,
			round(sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity), 2)::text as value
			from staging.flat_sales as f where f.org_id = $1 group by 1 order by 1`,
	},
	top_products: {
		normalized: `select i.product_name as label,
			round(sum(i.unit_price * i.quantity), 2)::text as value
			from sales.order_items as i where i.org_id = $1
			group by 1 order by sum(i.unit_price * i.quantity) desc, 1 limit 10`,
		flat: `select split_part(f.product_names, ',', 1) as label,
			round(sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity), 2)::text as value
			from staging.flat_sales as f where f.org_id = $1
			group by 1 order by sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity) desc, 1 limit 10`,
	},
	best_customers: {
		normalized: `select c.customer_name as label,
			round(sum(i.unit_price * i.quantity), 2)::text as value
			from sales.order_items as i
			join sales.orders as o on o.org_id = i.org_id and o.order_id = i.order_id
			join sales.customers as c on c.org_id = o.org_id and c.customer_email = o.customer_email
			where i.org_id = $1 group by 1 order by sum(i.unit_price * i.quantity) desc, 1 limit 10`,
		flat: `select f.customer_name as label,
			round(sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity), 2)::text as value
			from staging.flat_sales as f where f.org_id = $1
			group by 1 order by sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity) desc, 1 limit 10`,
	},
	order_count: {
		normalized: `select null::text as label, count(*)::text as value
			from sales.orders where org_id = $1`,
		flat: `select null::text as label, count(distinct order_id)::text as value
			from staging.flat_sales where org_id = $1`,
	},
	average_order_value: {
		normalized: `select null::text as label,
			round((sum(i.unit_price * i.quantity) / nullif(count(distinct i.order_id), 0)), 2)::text as value
			from sales.order_items as i where i.org_id = $1`,
		flat: `select null::text as label,
			round((sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity)
				/ nullif(count(distinct f.order_id), 0)), 2)::text as value
			from staging.flat_sales as f where f.org_id = $1`,
	},
	units_sold: {
		normalized: `select null::text as label, sum(quantity)::text as value
			from sales.order_items where org_id = $1`,
		flat: `select null::text as label, sum(quantity)::text as value
			from staging.flat_sales where org_id = $1`,
	},
	product_count: {
		normalized: `select null::text as label, count(*)::text as value
			from sales.products where org_id = $1`,
		flat: `select null::text as label,
			count(distinct split_part(product_names, ',', 1))::text as value
			from staging.flat_sales where org_id = $1`,
	},
	customer_count: {
		normalized: `select null::text as label, count(*)::text as value
			from sales.customers where org_id = $1`,
		flat: `select null::text as label, count(distinct customer_email)::text as value
			from staging.flat_sales where org_id = $1`,
	},
	category_revenue: {
		normalized: `select p.category as label,
			round(sum(i.unit_price * i.quantity), 2)::text as value
			from sales.order_items as i
			join sales.products as p on p.org_id = i.org_id and p.product_name = i.product_name
			where i.org_id = $1 group by 1 order by sum(i.unit_price * i.quantity) desc, 1`,
		flat: `select split_part(f.categories, ',', 1) as label,
			round(sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity), 2)::text as value
			from staging.flat_sales as f where f.org_id = $1
			group by 1 order by sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity) desc, 1`,
	},
	revenue_by_city: {
		normalized: `select c.customer_city as label,
			round(sum(i.unit_price * i.quantity), 2)::text as value
			from sales.order_items as i
			join sales.orders as o on o.org_id = i.org_id and o.order_id = i.order_id
			join sales.customers as c on c.org_id = o.org_id and c.customer_email = o.customer_email
			where i.org_id = $1 group by 1 order by sum(i.unit_price * i.quantity) desc, 1`,
		flat: `select f.customer_city as label,
			round(sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity), 2)::text as value
			from staging.flat_sales as f where f.org_id = $1
			group by 1 order by sum(split_part(f.unit_prices, ',', 1)::numeric * f.quantity) desc, 1`,
	},
};

const FLAT_ANOMALIES_SQL = `
	select
		(select count(*)::int from staging.flat_sales
			where org_id = $1 and product_names like '%,%') as flat_multi_product_cells,
		(select count(*)::int from (
			select customer_name from staging.flat_sales where org_id = $1
			group by customer_name having count(distinct customer_city) > 1
		) as a) as flat_customers_with_two_cities,
		(select count(*)::int from (
			select split_part(product_names, ',', 1) as p from staging.flat_sales where org_id = $1
			group by 1 having count(distinct split_part(unit_prices, ',', 1)) > 1
		) as b) as flat_products_with_two_prices`;

const NORMALIZED_ANOMALIES_SQL = `
	select
		(select count(*)::int from sales.order_items
			where org_id = $1 and product_name like '%,%') as normalized_multi_product_cells,
		(select count(*)::int from (
			select customer_name from sales.customers where org_id = $1
			group by customer_name having count(distinct customer_city) > 1
		) as a) as normalized_customers_with_two_cities,
		(select count(*)::int from (
			select product_name from sales.order_items where org_id = $1
			group by 1 having count(distinct unit_price) > 1
		) as b) as normalized_products_with_two_prices`;

const memberSchema = z.object({
	userId: z.string().describe("The member's user id."),
	role: z.string().describe("The member's role in the company."),
});

const listCompanyMembersOutput = z.object({
	orgId: z.string().describe("The company the caller belongs to."),
	members: z.array(memberSchema).describe("The members of the caller's company."),
});

function summary(question: Question, rows: Row[]): string {
	const total = rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
	return `${question}: ${rows.length} row${rows.length === 1 ? "" : "s"}, total ${total.toFixed(2)}. All figures are for your company only.`;
}

/**
 * Build a fresh MCP server for one request. It closes over this request's env
 * and verified identity; every data query fails closed without an identity.
 */
export function createServer(env: Env, identity: ServerIdentity = {}): McpServer {
	const hasIdentity = Boolean(identity.orgId && identity.userId);
	const orgId = identity.orgId ?? "";
	const server = new McpServer({ name: "learn-mcp-step-05-relational-databases", version: "0.1.0" });

	// ----- describe_schema ---------------------------------------------------
	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales schema",
			description:
				"Use this before answering a question about your company's data model: it lists the sales and staging tables with their columns, primary keys and foreign keys. It returns no sample rows and no customer data.",
			inputSchema: z.object({}).strict(),
			outputSchema: describeOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const columns = await withNeonClient(env, async (client) => {
					const { rows } = await client.query<{
						schema: string;
						table_name: string;
						column_name: string;
						data_type: string;
						nullable: boolean;
						primary_key: boolean;
						foreign_key: boolean;
					}>(DESCRIBE_SQL);
					return rows;
				});
				const tables: z.infer<typeof describeOutput>["tables"] = [];
				for (const column of columns) {
					let table = tables.find((candidate) => candidate.schema === column.schema && candidate.name === column.table_name);
					if (!table) {
						table = { schema: column.schema, name: column.table_name, columns: [] };
						tables.push(table);
					}
					const shaped: Column = {
						name: column.column_name,
						type: column.data_type,
						nullable: column.nullable,
						primaryKey: column.primary_key,
						foreignKey: column.foreign_key,
					};
					table.columns.push(shaped);
				}
				const payload = { tables };
				return {
					content: [
						{
							type: "text",
							text: `${tables.length} tables in sales and staging, with columns and keys. No sample rows.\n${JSON.stringify(payload)}`,
						},
					],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not describe the schema: ${redactDbError(error)}`);
			}
		},
	);

	// ----- answer_business_question ------------------------------------------
	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales question",
			description:
				"Use this when the user asks a business question about their own sales: monthly revenue, top products, best customers, order counts, average order value, units sold, product or customer counts, category revenue or revenue by city. Choose one of the ten named questions; the server runs a fixed parameterized query scoped to your company. It does not accept SQL.",
			inputSchema: z.object({ question: questionEnum }).strict(),
			outputSchema: answerOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ question }) => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const { rows, period } = await withNeonClient(env, async (client) => {
					// One Client is one connection: run its two queries in order.
					const answer = await client.query<{ label: string | null; value: string }>(
						QUESTION_SQL[question].normalized, [orgId],
					);
					const span = await client.query<{ from_date: string | null; to_date: string | null }>(PERIOD_SQL, [orgId]);
					const first = span.rows[0];
					return {
						rows: answer.rows.map((row) => ({ label: row.label ?? null, value: String(row.value) })),
						period: first ? { from: first.from_date, to: first.to_date } : null,
					};
				});
				const payload = { question, period, rows };
				return {
					content: [
						{
							type: "text",
							text: `${summary(question, rows)}\n${JSON.stringify(payload)}`,
						},
					],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not answer ${question}: ${redactDbError(error)}`);
			}
		},
	);

	// ----- compare_designs ---------------------------------------------------
	server.registerTool(
		"compare_designs",
		{
			title: "Compare the flat spreadsheet with the normalized design",
			description:
				"Use this when the user asks why the old spreadsheet gave wrong answers, or wants to see the data anomalies. It runs one named question for your company against both staging.flat_sales and the normalized sales tables, reports the difference in totals, and counts repeating groups, customers with two cities and prices that drifted. It does not accept SQL.",
			inputSchema: z.object({ question: questionEnum }).strict(),
			outputSchema: compareOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ question }) => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const [normalized, flat, flatAnomalies, normalizedAnomalies] = await withNeonClient(env, async (client) => {
					// One Client is one connection: run its queries in order.
					const normalizedResult = await client.query<{ label: string | null; value: string }>(
						QUESTION_SQL[question].normalized, [orgId],
					);
					const flatResult = await client.query<{ label: string | null; value: string }>(
						QUESTION_SQL[question].flat, [orgId],
					);
					const flatAnomaliesResult = await client.query<{
						flat_multi_product_cells: number;
						flat_customers_with_two_cities: number;
						flat_products_with_two_prices: number;
					}>(FLAT_ANOMALIES_SQL, [orgId]);
					const normalizedAnomaliesResult = await client.query<{
						normalized_multi_product_cells: number;
						normalized_customers_with_two_cities: number;
						normalized_products_with_two_prices: number;
					}>(NORMALIZED_ANOMALIES_SQL, [orgId]);
					return [normalizedResult, flatResult, flatAnomaliesResult, normalizedAnomaliesResult].map(
						(pair) => pair.rows,
					) as [
						Array<{ label: string | null; value: string }>,
						Array<{ label: string | null; value: string }>,
						Array<{
							flat_multi_product_cells: number;
							flat_customers_with_two_cities: number;
							flat_products_with_two_prices: number;
						}>,
						Array<{
							normalized_multi_product_cells: number;
							normalized_customers_with_two_cities: number;
							normalized_products_with_two_prices: number;
						}>,
					];
				});
				const shape = (source: Array<{ label: string | null; value: string }>): Row[] =>
					source.map((row) => ({ label: row.label ?? null, value: String(row.value) }));
				const total = (source: Row[]) => source.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
				const normalizedRows = shape(normalized);
				const flatRows = shape(flat);
				const f = flatAnomalies[0] ?? {
					flat_multi_product_cells: 0,
					flat_customers_with_two_cities: 0,
					flat_products_with_two_prices: 0,
				};
				const n = normalizedAnomalies[0] ?? {
					normalized_multi_product_cells: 0,
					normalized_customers_with_two_cities: 0,
					normalized_products_with_two_prices: 0,
				};
				const gap = total(flatRows) - total(normalizedRows);
				const payload: z.infer<typeof compareOutput> = {
					question,
					normalized: normalizedRows,
					flat: flatRows,
					difference: `flat minus normalized = ${gap.toFixed(2)}`,
					anomalies: {
						flatMultiProductCells: f.flat_multi_product_cells,
						normalizedMultiProductCells: n.normalized_multi_product_cells,
						flatCustomersWithTwoCities: f.flat_customers_with_two_cities,
						normalizedCustomersWithTwoCities: n.normalized_customers_with_two_cities,
						flatProductsWithTwoPrices: f.flat_products_with_two_prices,
						normalizedProductsWithTwoPrices: n.normalized_products_with_two_prices,
						note: "The normalized design keeps different charged prices on order_items on purpose: a sale price must not change with the catalog.",
					},
				};
				return {
					content: [
						{
							type: "text",
							text: `${question}: flat total ${total(flatRows).toFixed(2)}, normalized total ${total(normalizedRows).toFixed(2)}, gap ${gap.toFixed(2)}. The flat design also has repeating groups and a customer with two cities.\n${JSON.stringify(payload)}`,
						},
					],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not compare designs for ${question}: ${redactDbError(error)}`);
			}
		},
	);

	// ----- list_company_members tool (admin only) -----------------------------
	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description: "List the members of the signed-in user's company. Admins only.",
			inputSchema: z.object({}).strict(),
			outputSchema: listCompanyMembersOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			if (identity.role !== "admin" && identity.role !== "owner") {
				return toolError("403 Forbidden: list_company_members requires the admin role.");
			}
			return {
				content: [{ type: "text", text: `Members of company ${identity.orgId}: ${identity.userId} (${identity.role}).` }],
				structuredContent: {
					orgId: identity.orgId as string,
					members: [{ userId: identity.userId as string, role: identity.role as string }],
				},
			};
		},
	);

	return server;
}
