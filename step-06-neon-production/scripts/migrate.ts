import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { ownerUrlFor, redact, resolveTarget, root } from "./target.ts";

// Applies db/migrations/*.sql in filename order, once each, to one Neon branch.
// The owner URL comes only from the shell env for the chosen target; the Worker
// never sees it. Nothing here prints that URL.
const migrationsDir = join(root, "db", "migrations");

async function main(): Promise<void> {
	const target = resolveTarget();
	const connectionString = ownerUrlFor(target);
	const client = new Client({ connectionString });
	client.on("error", (error) => {
		console.error("Migration pg client error:", (error as { code?: unknown } | null)?.code ?? "unknown", redact(error));
	});

	await client.connect();
	try {
		await client.query(`create table if not exists schema_migrations (
			name text primary key,
			applied_at timestamptz not null default now()
		)`);
		const files = existsSync(migrationsDir)
			? readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort()
			: [];
		const { rows } = await client.query<{ name: string }>("select name from schema_migrations");
		const applied = new Set(rows.map((row) => row.name));
		let count = 0;
		for (const file of files) {
			if (applied.has(file)) {
				console.log(`skip ${file} (already applied)`);
				continue;
			}
			const sql = readFileSync(join(migrationsDir, file), "utf8");
			await client.query("begin");
			try {
				// FORCE RLS applies to the owner too. The demo rows in migrations
				// 0001-0004 are written as this company, inside the transaction.
				await client.query("select set_config('app.tenant_id', $1, true)", ["demo"]);
				await client.query(sql);
				await client.query("insert into schema_migrations (name) values ($1)", [file]);
				await client.query("commit");
				console.log(`applied ${file}`);
				count += 1;
			} catch (error) {
				await client.query("rollback");
				console.error(`failed ${file}:`, redact(error));
				throw error;
			}
		}
		console.log(`${target}: ${count} applied, ${files.length - count} already recorded.`);
	} finally {
		await client.end().catch(() => {});
	}
}

main().catch((error) => {
	console.error("Migration run failed:", redact(error));
	process.exitCode = 1;
});
