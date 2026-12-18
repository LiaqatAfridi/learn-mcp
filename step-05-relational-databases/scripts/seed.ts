import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

// Copies the demo company's rows into your own Better Auth organization, so
// the signed-in account in step 4 sees them. The target id is a parameter,
// never text interpolated into SQL. Nothing here prints the connection string.
const root = dirname(dirname(fileURLToPath(import.meta.url)));

function redact(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");
}

function readDevVars(): Map<string, string> {
	const values = new Map<string, string>();
	for (const line of readFileSync(join(root, ".dev.vars"), "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		const raw = trimmed.slice(eq + 1).trim();
		values.set(trimmed.slice(0, eq).trim(), /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw);
	}
	return values;
}

async function main(): Promise<void> {
	const index = process.argv.indexOf("--org");
	const targetOrg = (index >= 0 ? process.argv[index + 1] : process.env.SEED_ORG_ID)?.trim();
	if (!targetOrg) {
		console.error("Usage: npm run db:seed -- --org <your-company-id>");
		console.error("Find the id in the Better Auth organization row for your signed-in account.");
		process.exitCode = 1;
		return;
	}

	const client = new Client({ connectionString: readDevVars().get("DATABASE_URL") });
	client.on("error", (error) => {
		const code = (error as { code?: unknown } | null)?.code;
		console.error("Seed pg client error:", typeof code === "string" ? code : "unknown", redact(error));
	});
	await client.connect();
	try {
		const copy = async (label: string, sql: string): Promise<void> => {
			const { rowCount } = await client.query(sql, [targetOrg]);
			console.log(`${label}: ${rowCount ?? 0} row(s) copied`);
		};

		// Parent tables first, so every foreign key already has its target.
		await copy("customers", `
			insert into sales.customers (org_id, customer_email, customer_name, customer_city)
			select $1, customer_email, customer_name, customer_city
			from sales.customers where org_id = 'demo'
			on conflict (org_id, customer_email) do nothing`);
		await copy("categories", `
			insert into sales.categories (org_id, category, category_description)
			select $1, category, category_description
			from sales.categories where org_id = 'demo'
			on conflict (org_id, category) do nothing`);
		await copy("products", `
			insert into sales.products (org_id, product_name, category, list_price)
			select $1, product_name, category, list_price
			from sales.products where org_id = 'demo'
			on conflict (org_id, product_name) do nothing`);
		await copy("orders", `
			insert into sales.orders (org_id, order_id, order_date, customer_email)
			select $1, order_id, order_date, customer_email
			from sales.orders where org_id = 'demo'
			on conflict (org_id, order_id) do nothing`);
		await copy("order_items", `
			insert into sales.order_items (org_id, order_id, product_name, unit_price, quantity)
			select $1, order_id, product_name, unit_price, quantity
			from sales.order_items where org_id = 'demo'
			on conflict (org_id, order_id, product_name) do nothing`);
	} finally {
		await client.end().catch(() => {});
	}
}

main().catch((error) => {
	console.error("Seed run failed:", redact(error));
	process.exitCode = 1;
});
