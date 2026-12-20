import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ServerIdentity } from "./identity.ts";
import { forTenant, redactDbError, type TenantContext } from "./db.ts";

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
export const QUESTION_SQL: Record<Question, { normalized: string; flat: string }> = {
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

// ----- step 6 queries -------------------------------------------------------
// Every business query below filters on org_id with the company from the token
// as $1. The static query check in tests reads businessQueries() to enforce
// that, because row-level security hides a missing filter rather than failing.
export const LIST_ORDERS_SQL = `
	select o.order_id as order_id,
		o.order_date::text as order_date,
		o.customer_email as customer_email,
		coalesce(json_agg(json_build_object(
			'productName', i.product_name,
			'unitPrice', i.unit_price::text,
			'quantity', i.quantity
		) order by i.product_name) filter (where i.product_name is not null), '[]'::json) as items
	from sales.orders as o
	left join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
	where o.org_id = $1
		and ($2::date is null or o.order_date >= $2::date)
		and ($3::date is null or o.order_date <= $3::date)
		and ($4::text is null or o.customer_email = $4)
		and ($5::text is null or exists (
			select 1 from sales.order_items as x
			where x.org_id = o.org_id and x.order_id = o.order_id and x.product_name = $5
		))
		and ($6::text is null or o.order_id > $6)
	group by o.order_id, o.order_date, o.customer_email
	order by o.order_id
	limit $7`;

export const GET_ORDER_SQL = `
	select o.order_id as order_id, o.order_date::text as order_date,
		o.customer_email as customer_email
	from sales.orders as o where o.org_id = $1 and o.order_id = $2`;

export const GET_ORDER_ITEMS_SQL = `
	select product_name, unit_price::text as unit_price, quantity
	from sales.order_items where org_id = $1 and order_id = $2 order by product_name`;

export const CREATE_ORDER_HEADER_SQL = `
	insert into sales.orders (org_id, order_id, order_date, customer_email)
	values ($1, $2, $3::date, $4)`;

export const CREATE_ORDER_ITEM_SQL = `
	insert into sales.order_items (org_id, order_id, product_name, unit_price, quantity)
	select $1, $2, p.product_name, p.list_price, $4
	from sales.products as p where p.org_id = $1 and p.product_name = $3`;

export const CREATED_ITEM_PRICE_SQL = `
	select unit_price::text as unit_price
	from sales.order_items where org_id = $1 and order_id = $2 and product_name = $3`;

/** The reviewed business queries, read fresh so a test can plant a bug in one. */
export function businessQueries(): Record<string, string> {
	const questions: Record<string, string> = {};
	for (const [name, pair] of Object.entries(QUESTION_SQL)) {
		questions[`${name}_normalized`] = pair.normalized;
		questions[`${name}_flat`] = pair.flat;
	}
	return {
		period: PERIOD_SQL,
		flat_anomalies: FLAT_ANOMALIES_SQL,
		normalized_anomalies: NORMALIZED_ANOMALIES_SQL,
		list_orders: LIST_ORDERS_SQL,
		get_order: GET_ORDER_SQL,
		get_order_items: GET_ORDER_ITEMS_SQL,
		create_order_header: CREATE_ORDER_HEADER_SQL,
		create_order_item: CREATE_ORDER_ITEM_SQL,
		created_item_price: CREATED_ITEM_PRICE_SQL,
		...questions,
	};
}

const orderItemOutput = z.object({
	productName: z.string(),
	unitPrice: z.string().describe("The price charged on this order line, as text."),
	quantity: z.number().int(),
});

const listOrdersOutput = z.object({
	orders: z.array(z.object({
		orderId: z.string(),
		orderDate: z.string(),
		customerEmail: z.string(),
		items: z.array(orderItemOutput),
	})),
	nextCursor: z.string().nullable(),
	hasMore: z.boolean(),
});

const summaryGroupBy = z.enum(["month", "product", "customer"]).describe(
	"Group totals by month, product or customer.",
);
const summaryOutput = z.object({
	groupBy: summaryGroupBy,
	rows: z.array(rowSchema),
	total: z.string(),
});

const createOrderInput = z.object({
	orderId: z.string().min(1).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
	orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD."),
	customerEmail: z.string().email().max(200),
	items: z.array(z.object({
		productName: z.string().min(1).max(200),
		quantity: z.number().int().positive().max(10000),
	})).min(1).max(50),
}).strict();

const createOrderOutput = z.object({
	status: z.literal("created"),
	order: z.object({
		orderId: z.string(),
		orderDate: z.string(),
		customerEmail: z.string(),
		items: z.array(orderItemOutput),
	}),
});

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
	const ctx: TenantContext = { env, identity };
	const server = new McpServer({ name: "learn-mcp-step-06-neon-production", version: "0.1.0" });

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
				const columns = await forTenant(ctx, async (client) => {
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
				const { rows, period } = await forTenant(ctx, async (client) => {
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
				const [normalized, flat, flatAnomalies, normalizedAnomalies] = await forTenant(ctx, async (client) => {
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

	// ----- list_orders -------------------------------------------------------
	server.registerTool(
		"list_orders",
		{
			title: "List orders",
			description:
				"Page through your company's orders, newest-first by order id, with optional filters for date range, customer email and product. Returns a small page and a cursor for the next one.",
			inputSchema: z.object({
				dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").optional()
					.describe("Include orders on or after this date."),
				dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").optional()
					.describe("Include orders on or before this date."),
				customerEmail: z.string().email().optional().describe("Only this customer's orders."),
				product: z.string().min(1).max(200).optional().describe("Only orders containing this product."),
				limit: z.number().int().min(1).max(50).default(20),
				cursor: z.string().min(1).optional().describe("Continue after this order id."),
			}).strict(),
			outputSchema: listOrdersOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ dateFrom, dateTo, customerEmail, product, limit, cursor }) => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const fetched = await forTenant(ctx, async (client) => {
					const { rows } = await client.query<{
						order_id: string; order_date: string; customer_email: string; items: unknown;
					}>(LIST_ORDERS_SQL, [
						orgId, dateFrom ?? null, dateTo ?? null, customerEmail ?? null,
						product ?? null, cursor ?? null, limit + 1,
					]);
					return rows;
				});
				const hasMore = fetched.length > limit;
				const page = hasMore ? fetched.slice(0, limit) : fetched;
				const payload: z.infer<typeof listOrdersOutput> = {
					orders: page.map((row) => ({
						orderId: row.order_id,
						orderDate: row.order_date,
						customerEmail: row.customer_email,
						items: (row.items as Array<{ productName: string; unitPrice: string; quantity: number }>) ?? [],
					})),
					nextCursor: hasMore ? (page.at(-1)?.order_id ?? null) : null,
					hasMore,
				};
				return {
					content: [{
						type: "text",
						text: `${payload.orders.length} order(s) for your company${hasMore ? ", more available" : ""}.\n${JSON.stringify(payload)}`,
					}],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not list orders: ${redactDbError(error)}`);
			}
		},
	);

	// ----- get_sales_summary -------------------------------------------------
	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Totals for your company grouped by month, product or customer. Returns a short summary table, not a whole order list.",
			inputSchema: z.object({ groupBy: summaryGroupBy }).strict(),
			outputSchema: summaryOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ groupBy }) => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const question = ({ month: "monthly_revenue", product: "top_products", customer: "best_customers" } as const)[groupBy];
				const rows = await forTenant(ctx, async (client) => {
					const { rows } = await client.query<{ label: string | null; value: string }>(
						QUESTION_SQL[question].normalized, [orgId],
					);
					return rows;
				});
				const shaped: Row[] = rows.map((row) => ({ label: row.label ?? null, value: String(row.value) }));
				const total = shaped.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
				const payload: z.infer<typeof summaryOutput> = {
					groupBy,
					rows: shaped,
					total: total.toFixed(2),
				};
				return {
					content: [{
						type: "text",
						text: `${groupBy} summary for your company: ${shaped.length} row(s), total ${total.toFixed(2)}.\n${JSON.stringify(payload)}`,
					}],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not summarize sales: ${redactDbError(error)}`);
			}
		},
	);

	// ----- get_order ---------------------------------------------------------
	server.registerTool(
		"get_order",
		{
			title: "Get one order",
			description: "Return one of your company's orders with its lines. Use list_orders to find ids.",
			inputSchema: z.object({ orderId: z.string().min(1).max(40) }).strict(),
			outputSchema: z.object({ order: z.object({
				orderId: z.string(), orderDate: z.string(), customerEmail: z.string(), items: z.array(orderItemOutput),
			}) }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ orderId }) => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const order = await forTenant(ctx, async (client) => {
					const header = await client.query<{
						order_id: string; order_date: string; customer_email: string;
					}>(GET_ORDER_SQL, [orgId, orderId]);
					const first = header.rows[0];
					// A row belonging to another company is invisible to RLS, so
					// this is the same answer as a missing id: no existence leak.
					if (!first) return undefined;
					const items = await client.query<{
						product_name: string; unit_price: string; quantity: number;
					}>(GET_ORDER_ITEMS_SQL, [orgId, orderId]);
					return {
						orderId: first.order_id,
						orderDate: first.order_date,
						customerEmail: first.customer_email,
						items: items.rows.map((row) => ({
							productName: row.product_name, unitPrice: String(row.unit_price), quantity: row.quantity,
						})),
					};
				});
				if (!order) return toolError("Order not found.");
				const payload = { order };
				return {
					content: [{ type: "text", text: `Order ${order.orderId}:\n${JSON.stringify(payload)}` }],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not get order: ${redactDbError(error)}`);
			}
		},
	);

	// ----- create_order ------------------------------------------------------
	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Record a new order and its lines for your company. The header and all lines are written in one transaction; each line copies the product's current catalogue price into unit_price.",
			inputSchema: createOrderInput,
			outputSchema: createOrderOutput,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async (input) => {
			if (!hasIdentity) return toolError(AUTH_REQUIRED);
			try {
				const items = await forTenant(ctx, async (client) => {
					await client.query(CREATE_ORDER_HEADER_SQL, [
						orgId, input.orderId, input.orderDate, input.customerEmail,
					]);
					const written: Array<{ productName: string; unitPrice: string; quantity: number }> = [];
					for (const item of input.items) {
						const { rowCount } = await client.query(CREATE_ORDER_ITEM_SQL, [
							orgId, input.orderId, item.productName, item.quantity,
						]);
						if (rowCount !== 1) throw new Error(`Unknown product: ${item.productName}`);
						const { rows } = await client.query<{ unit_price: string }>(CREATED_ITEM_PRICE_SQL, [
							orgId, input.orderId, item.productName,
						]);
						written.push({
							productName: item.productName,
							unitPrice: String(rows[0]?.unit_price ?? ""),
							quantity: item.quantity,
						});
					}
					return written;
				});
				const payload: z.infer<typeof createOrderOutput> = {
					status: "created",
					order: {
						orderId: input.orderId,
						orderDate: input.orderDate,
						customerEmail: input.customerEmail,
						items,
					},
				};
				return {
					content: [{ type: "text", text: `Created order ${input.orderId}:\n${JSON.stringify(payload)}` }],
					structuredContent: payload,
				};
			} catch (error) {
				return toolError(`Could not create order: ${redactDbError(error)}`);
			}
		},
	);

	return server;
}
