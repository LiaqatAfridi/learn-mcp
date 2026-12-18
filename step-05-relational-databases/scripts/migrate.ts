import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

// Applies db/migrations/*.sql in filename order, once each, to the Neon branch
// named by DATABASE_URL. Only this script uses the owner connection string;
// the Worker holds a restricted one. Nothing here prints that string.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const migrationsDir = join(root, "db", "migrations");

function redact(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");
}

/** Local runs take the owner connection string from the git-ignored .dev.vars. */
function readDevVars(): Map<string, string> {
	const values = new Map<string, string>();
	const path = join(root, ".dev.vars");
	if (!existsSync(path)) return values;
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("="); // URLs can contain '='; split on the first one.
		if (eq === -1) continue;
		const raw = trimmed.slice(eq + 1).trim();
		const value = /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
		values.set(trimmed.slice(0, eq).trim(), value);
	}
	return values;
}

async function main(): Promise<void> {
	// --from-env KEY lets a one-off run (for example a fresh deploy branch)
	// use a different .dev.vars key. The key name is printed; the value is not.
	const fromIndex = process.argv.indexOf("--from-env");
	const envKey = fromIndex >= 0 ? process.argv[fromIndex + 1] : "DATABASE_URL";
	if (!envKey || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey)) {
		console.error("Usage: npm run db:migrate -- [--from-env KEY]");
		process.exitCode = 1;
		return;
	}
	const connectionString = process.env[envKey] ?? readDevVars().get(envKey);
	if (!connectionString) {
		console.error(`No connection string found for ${envKey}. Put it in .dev.vars or set it in the environment.`);
		process.exitCode = 1;
		return;
	}

	const client = new Client({ connectionString });
	client.on("error", (error) => {
		const code = (error as { code?: unknown } | null)?.code;
		console.error("Migration pg client error:", typeof code === "string" ? code : "unknown", redact(error));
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
		console.log(`${count} applied, ${files.length - count} already recorded.`);
	} finally {
		await client.end().catch(() => {});
	}
}

main().catch((error) => {
	console.error("Migration run failed:", redact(error));
	process.exitCode = 1;
});
