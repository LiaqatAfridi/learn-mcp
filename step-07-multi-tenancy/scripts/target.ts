import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** One place for the rules that decide which database a script may touch. */
export const root = dirname(dirname(fileURLToPath(import.meta.url)));

export type Target = "dev" | "test" | "test-enterprise" | "step-07" | "step-07-enterprise";

// The Neon branches step-07 (shared tier) and step-07-enterprise (dedicated
// tier) already exist as children of the empty production branch -- never as
// children of step 06's branch. Their owner URLs live in git-ignored files
// outside the repo; the Worker and tests use the restricted connector URL.
// step-07-test is also a child of production and holds only test data.
const OWNER_FILES: Record<Target, { key: string; path?: string; database?: string }> = {
	dev: { key: "DEV_OWNER_URL" },
	test: { key: "TEST_DATABASE_URL", path: join(homedir(), "secrets", "step07-test.env") },
	"test-enterprise": {
		key: "TEST_DATABASE_URL",
		path: join(homedir(), "secrets", "step07-test.env"),
		// A separate database on the same branch, so a dedicated-tier test can
		// never read the shared-tier test tables.
		database: "step07_test_enterprise",
	},
	"step-07": { key: "STEP07_OWNER_URL", path: join(homedir(), "secrets", "step07-shared.env") },
	"step-07-enterprise": {
		key: "STEP07_ENTERPRISE_OWNER_URL",
		path: join(homedir(), "secrets", "step07-enterprise.env"),
	},
};

/** Read one KEY=VALUE line without echoing the value anywhere. */
function valueFromFile(path: string, key: string): string | undefined {
	if (!existsSync(path)) return undefined;
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq === -1) continue;
		if (trimmed.slice(0, eq).trim() !== key) continue;
		const raw = trimmed.slice(eq + 1).trim();
		return /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
	}
	return undefined;
}

export function resolveTarget(argv: string[] = process.argv.slice(2)): Target {
	const index = argv.indexOf("--target");
	const raw = index >= 0 ? argv[index + 1] : undefined;
	const allowed: Target[] = ["dev", "test", "test-enterprise", "step-07", "step-07-enterprise"];
	if (!allowed.includes(raw as Target)) {
		throw new Error("Usage: --target dev|test|test-enterprise|step-07|step-07-enterprise");
	}
	if (raw === "step-07" && !argv.includes("--confirm-step-07")) {
		throw new Error("The step-07 (shared production) branch requires --confirm-step-07 as well as --target step-07.");
	}
	if (raw === "step-07-enterprise" && !argv.includes("--confirm-step-07-enterprise")) {
		throw new Error(
			"The step-07-enterprise (dedicated) branch requires --confirm-step-07-enterprise as well as --target step-07-enterprise.",
		);
	}
	return raw as Target;
}

/** Owner URLs are read from the secret files for step 07, never printed. */
export function ownerUrlFor(target: Target): string {
	const { key, path, database } = OWNER_FILES[target];
	const url = path ? valueFromFile(path, key) : process.env[key];
	if (!url) {
		throw new Error(`${key} is not set in ${path ?? "the shell"}. Owner URLs are never printed.`);
	}
	if (!database) return url;
	const parsed = new URL(url);
	parsed.pathname = `/${database}`;
	return parsed.toString();
}

/** Keep connection strings and generated passwords out of any printed error. */
export function redact(error: unknown, secrets: string[] = []): string {
	let text = error instanceof Error ? error.message : String(error);
	text = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");
	for (const secret of secrets) {
		if (secret) text = text.split(secret).join("[redacted]");
	}
	return text;
}
