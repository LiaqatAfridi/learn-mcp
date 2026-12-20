import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** One place for the rules that decide which database a script may touch. */
export const root = dirname(dirname(fileURLToPath(import.meta.url)));

export type Target = "dev" | "test" | "step-06";

// Owner URLs live in the shell, never in .dev.vars: the Worker and tests use
// the restricted connector URL instead.
const OWNER_ENV: Record<Target, string> = {
	dev: "DEV_OWNER_URL",
	test: "TEST_OWNER_URL",
	"step-06": "STEP06_OWNER_URL",
};

export function resolveTarget(argv: string[] = process.argv.slice(2)): Target {
	const index = argv.indexOf("--target");
	const raw = index >= 0 ? argv[index + 1] : undefined;
	if (raw !== "dev" && raw !== "test" && raw !== "step-06") {
		throw new Error("Usage: --target dev|test|step-06");
	}
	if (raw === "step-06" && !argv.includes("--confirm-step-06")) {
		throw new Error("The step-06 (production) branch requires --confirm-step-06 as well as --target step-06.");
	}
	return raw;
}

export function ownerUrlFor(target: Target): string {
	const key = OWNER_ENV[target];
	const url = process.env[key];
	if (!url) {
		throw new Error(`${key} is not set in the shell. Owner URLs are never read from .dev.vars.`);
	}
	return url;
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
