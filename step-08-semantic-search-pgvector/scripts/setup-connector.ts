import { randomBytes, randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { ownerUrlFor, redact, resolveTarget, root } from "./target.ts";

// Enables the SQL-created connector role for one target and puts its credentials
// in local, git-ignored files only. No password or connection string is ever
// printed, logged, or written to a tracked file.
const ROLE = "learn_mcp_connector";
const LOCAL_ENV_KEY = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

// Exclude quotes, backslashes, whitespace, '#', '?', ':', '/' and '%': a raw
// '%' is not re-encoded by URL.password, so it would make a malformed URI.
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const SPECIAL = "!@$^&*-_";
const ALL = LOWER + UPPER + DIGITS + SPECIAL;

function newPassword(): string {
	const chars = [
		LOWER[randomInt(LOWER.length)],
		UPPER[randomInt(UPPER.length)],
		DIGITS[randomInt(DIGITS.length)],
		SPECIAL[randomInt(SPECIAL.length)],
	];
	// Extra entropy from the same RNG; 32 characters is well past Neon's minimum.
	const extra = randomBytes(32);
	for (let i = 0; i < 28; i += 1) chars.push(ALL[extra[i]! % ALL.length]);
	for (let i = chars.length - 1; i > 0; i -= 1) {
		const j = randomInt(i + 1);
		[chars[i], chars[j]] = [chars[j]!, chars[i]!];
	}
	return chars.join("");
}

function readPairs(path: string): Map<string, string> {
	const values = new Map<string, string>();
	if (!existsSync(path)) return values;
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		const raw = trimmed.slice(eq + 1).trim();
		values.set(trimmed.slice(0, eq).trim(), /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw);
	}
	return values;
}

function writePairs(path: string, values: Map<string, string>): void {
	const lines = [...values].map(([key, value]) => `${key}=${value}`);
	writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
}

async function main(): Promise<void> {
	const target = resolveTarget();
	const ownerUrl = ownerUrlFor(target);
	// The role is per branch, not per database. The second test database must
	// reuse the password already written for the first, or that URL goes stale.
	const prior = readPairs(join(root, ".dev.vars")).get("TEST_DATABASE_URL");
	const password = target === "test-enterprise" && prior
		? decodeURIComponent(new URL(prior).password)
		: newPassword();
	const connectorUrl = new URL(ownerUrl);
	connectorUrl.username = ROLE;
	connectorUrl.password = password;
	const localString = connectorUrl.toString();

	// The password is generated here, so it can be interpolated safely: it has
	// no quotes or backslashes. It is still redacted from every printed error.
	const client = new Client({ connectionString: ownerUrl });
	client.on("error", (error) => {
		console.error("Connector setup pg client error:", (error as { code?: unknown } | null)?.code ?? "unknown", redact(error, [password, localString, ownerUrl]));
	});
	await client.connect();
	try {
		await client.query(`ALTER ROLE ${ROLE} WITH LOGIN PASSWORD '${password}'`);
	} catch (error) {
		throw new Error(`Could not enable ${ROLE}: ${redact(error, [password, localString, ownerUrl])}`);
	} finally {
		await client.end().catch(() => {});
	}

	// The app and tests use the restricted URL; the Hyperdrive local string goes
	// in .env, which cf dev reads for CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE.
	const written: string[] = [];
	const devVarsKey: Record<string, string> = {
		dev: "DATABASE_URL",
		test: "TEST_DATABASE_URL",
		"test-enterprise": "TEST_ENTERPRISE_DATABASE_URL",
	};
	const key = devVarsKey[target];
	if (key) {
		const devVarsPath = join(root, ".dev.vars");
		const values = readPairs(devVarsPath);
		values.set(key, localString);
		writePairs(devVarsPath, values);
		written.push(".dev.vars");
	}
	// Only the two production branches get Hyperdrive local strings in .env;
	// test database URLs stay in .dev.vars so they cannot overwrite dev's
	// production connections.
	const envPath = join(root, ".env");
	const envKey = target === "step-08" ? LOCAL_ENV_KEY
		: target === "step-08-enterprise"
			? "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_HYPERDRIVE"
			: undefined;
	if (envKey) {
		const envValues = readPairs(envPath);
		envValues.set(envKey, localString);
		writePairs(envPath, envValues);
		written.push(".env");
	}

	console.log(`${target}: ${ROLE} enabled; connector credentials written to ${written.join(" and ")}.`);
}

main().catch((error) => {
	console.error("Connector setup failed:", redact(error));
	process.exitCode = 1;
});
