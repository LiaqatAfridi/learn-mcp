import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { EMBEDDING_MODEL, TEST_EMBEDDING_MODEL } from "../src/embed.ts";
import type { ServerIdentity } from "../src/identity.ts";
import { searchPolicy, type RetrievalContext, type RetrievalEnv } from "../src/retrieval.ts";
import { callWorkersAi, readAiCredentials, redact } from "./ai-client.ts";
import { ENTERPRISE_ORG, SHARED_ORG } from "./policies.ts";
import { root } from "./target.ts";

/**
 * npm run eval:retrieval — run the fixed question set in evals/retrieval.json
 * against the real searchPolicy function (same SQL, same RLS, same threshold).
 *
 * Default (CI): deterministic test embedder on the two local test databases.
 * --real: bge-m3 on Workers AI against the step-08 production branches.
 * --threshold X: sweep a threshold without editing the question set.
 * --hybrid-check: compare meaning vs words on three product-code questions.
 */
const isReal = process.argv.includes("--real");
const hybridCheck = process.argv.includes("--hybrid-check");
const thresholdArg = process.argv.indexOf("--threshold");
const set = JSON.parse(readFileSync(join(root, "evals", "retrieval.json"), "utf8")) as {
	threshold: number;
	testThreshold: number;
	questions: Array<{
		org: string;
		question: string;
		expected: "abstain" | { document: string; line: number };
	}>;
};
const threshold = thresholdArg >= 0
	? Number(process.argv[thresholdArg + 1])
	: isReal ? set.threshold : set.testThreshold;
if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error("Invalid --threshold.");

function pairs(path: string): Map<string, string> {
	const values = new Map<string, string>();
	if (!existsSync(path)) return values;
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
		const eq = trimmed.indexOf("=");
		const raw = trimmed.slice(eq + 1).trim();
		values.set(trimmed.slice(0, eq).trim(), /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw);
	}
	return values;
}

const creds = isReal ? readAiCredentials() : null;
const envFile = isReal ? ".env" : ".dev.vars";
const values = pairs(join(root, envFile));
// CI passes the test connector URLs as environment variables; locally they
// come from .dev.vars, so nothing is ever written into a tracked file.
const sharedUrl = isReal
	? values.get("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE") ?? ""
	: process.env.TEST_DATABASE_URL ?? values.get("TEST_DATABASE_URL") ?? "";
const enterpriseUrl = isReal
	? values.get("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_HYPERDRIVE") ?? ""
	: process.env.TEST_ENTERPRISE_DATABASE_URL ?? values.get("TEST_ENTERPRISE_DATABASE_URL") ?? "";
const secrets = [creds?.token ?? "", ...[...values.values()]];
if (!sharedUrl || !enterpriseUrl) throw new Error(`${envFile} is missing test/production connector URLs; run setup-connector first.`);

// At runtime we only need `AI.run`, so a small adapter passes the real REST
// model through the same embedTexts path the deployed Worker uses.
const ai = isReal
	? ({ run: async (_model: string, args: { text: string[] }) => ({
			data: await callWorkersAi(args.text, creds!),
		}) } as unknown as Ai)
	: undefined;

const retrievalEnv: RetrievalEnv = {
	HYPERDRIVE: { connectionString: sharedUrl },
	ENTERPRISE_HYPERDRIVE: { connectionString: enterpriseUrl },
	AI: ai,
	EMBED_TEST_MODEL: isReal ? undefined : TEST_EMBEDDING_MODEL,
};

function ctxFor(orgId: string): RetrievalContext {
	const identity: ServerIdentity = {
		orgId,
		userId: "retrieval-eval",
		role: "admin",
		tier: orgId === ENTERPRISE_ORG ? "enterprise" : "shared",
	};
	return { env: retrievalEnv, identity };
}

async function main(): Promise<void> {
	console.log(`Retrieval eval: ${isReal ? EMBEDDING_MODEL : TEST_EMBEDDING_MODEL}, threshold ${threshold}`);
	let found = 0;
	let answerable = 0;
	let abstained = 0;
	let shouldAbstain = 0;
	for (const [index, item] of set.questions.entries()) {
		const result = await searchPolicy(ctxFor(item.org), item.question, threshold);
		if (item.expected === "abstain") {
			shouldAbstain += 1;
			const ok = result.abstained;
			if (ok) abstained += 1;
			console.log(`${String(index + 1).padStart(2)} ${item.org === ENTERPRISE_ORG ? "ENT" : "SHR"} expected abstain -> ${ok ? "ABSTAINED" : "answered"} ${ok ? "PASS" : "FAIL"}`);
		} else {
			answerable += 1;
			const expected = item.expected as { document: string; line: number };
			const hit = result.passages.find((p) => p.document === expected.document && p.line === expected.line);
			const rank = result.passages.findIndex((p) => p.document === expected.document && p.line === expected.line) + 1;
			if (hit) found += 1;
			console.log(`${String(index + 1).padStart(2)} ${item.org === ENTERPRISE_ORG ? "ENT" : "SHR"} ${expected.document}:${expected.line} -> ${rank ? `rank ${rank}, sim ${hit!.similarity.toFixed(3)}` : result.abstained ? "abstained" : "not in top 3"} ${hit ? "PASS" : "FAIL"}`);
		}
	}
	console.log(`Found in top three: ${found}/${answerable}; correct abstentions: ${abstained}/${shouldAbstain}`);
	if (hybridCheck) {
		const codes = ["Vaccine Cooler Box 12L", "Insulated Cold Pack 500g", "Basmati Rice 5kg"];
		const client = new Client({ connectionString: sharedUrl });
		await client.connect();
		try {
			await client.query("begin");
			await client.query("select set_config('app.tenant_id', $1, true)", [SHARED_ORG]);
			for (const code of codes) {
				const { rows } = await client.query<{ product_name: string }>(
					`select product_name from sales.products where org_id = $1
					  and (to_tsvector('english', product_name) @@ plainto_tsquery('english', $2)
					    or product_name ilike '%' || $2 || '%')`,
					[SHARED_ORG, code],
				);
				console.log(`words "${code}" -> ${rows.length} exact hit(s)`);
			}
			await client.query("commit");
		} catch (error) {
			await client.query("rollback");
			throw error;
		} finally {
			await client.end().catch(() => {});
		}
	}
	if (found < answerable || abstained < shouldAbstain) {
		console.error("Retrieval eval FAILED: a change made retrieval worse.");
		process.exitCode = 1;
	} else {
		console.log("Retrieval eval PASSED.");
	}
}

main().catch((error) => {
	console.error("Retrieval eval error:", redact(error instanceof Error ? error.message : String(error), secrets));
	process.exitCode = 1;
});
