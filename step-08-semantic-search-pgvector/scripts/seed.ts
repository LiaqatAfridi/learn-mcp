import { Client } from "pg";
import { ownerUrlFor, redact, resolveTarget } from "./target.ts";

// Copies the demo company's rows into your own Better Auth organization. Every
// write runs as the target company inside its own transaction, with the tenant
// set by set_config(..., true), so FORCE RLS accepts the inserts. The owner URL
// comes only from the shell env; nothing here prints it.
const DEMO = "demo";

async function main(): Promise<void> {
	const target = resolveTarget();
	const argv = process.argv.slice(2);
	const index = argv.indexOf("--org");
	const targetOrg = (index >= 0 ? argv[index + 1] : process.env.SEED_ORG_ID)?.trim();
	if (!targetOrg) {
		throw new Error("Usage: --target dev|test|test-enterprise|step-08|step-08-enterprise --org <your-company-id> [--order-prefix PREFIX]");
	}
	const prefixIndex = argv.indexOf("--order-prefix");
	const orderPrefix = (prefixIndex >= 0 ? argv[prefixIndex + 1] : "") ?? "";
	const client = new Client({ connectionString: ownerUrlFor(target) });
	client.on("error", (error) => {
		console.error("Seed pg client error:", (error as { code?: unknown } | null)?.code ?? "unknown", redact(error));
	});

	await client.connect();
	try {
		// Read the demo rows with the demo tenant set, stash them in a temp table
		// (which has no policy), then switch the tenant to the target and insert.
		const copy = async (
			label: string,
			temp: string,
			source: string,
			insert: string,
			prefixOrderIds = false,
		): Promise<void> => {
			await client.query("begin");
			try {
				await client.query("select set_config('app.tenant_id', $1, true)", [DEMO]);
				await client.query(`create temp table ${temp} on commit drop as ${source}`);
				if (prefixOrderIds && orderPrefix) {
					await client.query(`update ${temp} set order_id = $1 || order_id`, [orderPrefix]);
				}
				await client.query("select set_config('app.tenant_id', $1, true)", [targetOrg]);
				const { rowCount } = await client.query(insert, [targetOrg]);
				await client.query("commit");
				console.log(`${label}: ${rowCount ?? 0} row(s) copied`);
			} catch (error) {
				await client.query("rollback");
				throw error;
			}
		};

		await copy("customers", "seed_customers",
			`select customer_email, customer_name, customer_city from sales.customers where org_id = '${DEMO}'`,
			`insert into sales.customers (org_id, customer_email, customer_name, customer_city)
			 select $1, customer_email, customer_name, customer_city from seed_customers
			 on conflict (org_id, customer_email) do nothing`);

		await copy("categories", "seed_categories",
			`select category, category_description from sales.categories where org_id = '${DEMO}'`,
			`insert into sales.categories (org_id, category, category_description)
			 select $1, category, category_description from seed_categories
			 on conflict (org_id, category) do nothing`);

		await copy("products", "seed_products",
			`select product_name, category, list_price, description from sales.products where org_id = '${DEMO}'`,
			`insert into sales.products (org_id, product_name, category, list_price, description)
			 select $1, product_name, category, list_price, description from seed_products
			 on conflict (org_id, product_name) do nothing`);

		await copy("orders", "seed_orders",
			`select order_id, order_date, customer_email from sales.orders where org_id = '${DEMO}'`,
			`insert into sales.orders (org_id, order_id, order_date, customer_email)
			 select $1, order_id, order_date, customer_email from seed_orders
			 on conflict (org_id, order_id) do nothing`, true);

		await copy("order_items", "seed_order_items",
			`select order_id, product_name, unit_price, quantity from sales.order_items where org_id = '${DEMO}'`,
			`insert into sales.order_items (org_id, order_id, product_name, unit_price, quantity)
			 select $1, order_id, product_name, unit_price, quantity from seed_order_items
			 on conflict (org_id, order_id, product_name) do nothing`, true);
	} finally {
		await client.end().catch(() => {});
	}
}

main().catch((error) => {
	console.error("Seed run failed:", redact(error));
	process.exitCode = 1;
});
