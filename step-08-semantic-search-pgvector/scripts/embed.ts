import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { assertVectors, splitPolicyDocument, testEmbed, vectorLiteral } from "../src/embed.ts";
import { callWorkersAi, readAiCredentials, redact, EMBEDDING_MODEL, TEST_EMBEDDING_MODEL } from "./ai-client.ts";
import { POLICY_DOCUMENTS, SHARED_ORG, ENTERPRISE_ORG } from "./policies.ts";
import { root } from "./target.ts";

/**
 * npm run embed — split policies into one passage per rule, embed them with
 * bge-m3 (or the deterministic test model with --test), and load them for each
 * company into its own Neon branch under forced row-level security.
 *
 * --test loads the two local test databases with the test model, so CI needs no
 * Workers AI token and no network.
 */
const isTest = process.argv.includes("--test");
const envFile = isTest ? ".dev.vars" : ".env";
const sharedKey = isTest ? "TEST_DATABASE_URL" : "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const enterpriseKey = isTest ? "TEST_ENTERPRISE_DATABASE_URL" : "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_HYPERDRIVE";
const model = isTest ? TEST_EMBEDDING_MODEL : EMBEDDING_MODEL;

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

const env = pairs(join(root, envFile));
if (isTest) {
	if (process.env.TEST_DATABASE_URL) env.set("TEST_DATABASE_URL", process.env.TEST_DATABASE_URL);
	if (process.env.TEST_ENTERPRISE_DATABASE_URL) {
		env.set("TEST_ENTERPRISE_DATABASE_URL", process.env.TEST_ENTERPRISE_DATABASE_URL);
	}
}
const creds = isTest ? null : readAiCredentials();
const secrets = [creds?.token ?? "", ...[...env.values()]];

async function embed(texts: string[]): Promise<number[][]> {
	if (texts.length === 0) return [];
	const vectors = isTest ? testEmbed(texts) : await callWorkersAi(texts, creds!);
	assertVectors(vectors, texts.length, model);
	return vectors;
}

async function loadBranch(connectionString: string, label: string): Promise<void> {
	const client = new Client({ connectionString });
	client.on("error", (error) => {
		console.error(`${label} pg client error:`, redact(error instanceof Error ? error.message : String(error), secrets));
	});
	await client.connect();
	try {
		const orgIds = label === "shared" || label === "shared-test" ? [SHARED_ORG] : [ENTERPRISE_ORG];
		let totalPassages = 0;
		for (const orgId of orgIds) {
			const documents = POLICY_DOCUMENTS.filter((document) => document.orgId === orgId);
			await client.query("begin");
			try {
				await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
				for (const document of documents) {
					const passages = splitPolicyDocument(document.content);
					const vectors = await embed(passages.map((passage) => passage.content));
					await client.query(
						`delete from sales.policy_documents where org_id = $1 and document_id = $2`,
						[orgId, document.documentId],
					);
					await client.query(
						`insert into sales.policy_documents (org_id, document_id, title, file)
						 values ($1, $2, $3, $4)`,
						[orgId, document.documentId, document.title, document.file],
					);
					for (let i = 0; i < passages.length; i += 1) {
						await client.query(
							`insert into sales.policy_passages
								(org_id, document_id, line, content, embedding, embedding_model)
							 values ($1, $2, $3, $4, $5::vector, $6)`,
							[orgId, document.documentId, passages[i]!.line, passages[i]!.content,
								vectorLiteral(vectors[i]!), model],
						);
					}
					totalPassages += passages.length;
					console.log(`${label} / ${orgId} / ${document.documentId}: ${passages.length} passage(s)`);
				}
				// Embed product descriptions in the same company transaction.
				const { rows } = await client.query<{ product_name: string; description: string }>(
					`select product_name, description from sales.products
					  where org_id = $1 and description is not null`,
					[orgId],
				);
				if (rows.length > 0) {
					const vectors = await embed(rows.map((row) => row.description));
					for (let i = 0; i < rows.length; i += 1) {
						await client.query(
							`update sales.products
							    set description_embedding = $3::vector, description_model = $4
							  where org_id = $1 and product_name = $2`,
							[orgId, rows[i]!.product_name, vectorLiteral(vectors[i]!), model],
						);
					}
					console.log(`${label} / ${orgId} / products: ${rows.length} description(s)`);
				}
				await client.query("commit");
			} catch (error) {
				await client.query("rollback");
				throw error;
			}
		}
		console.log(`${label}: ${totalPassages} passage(s) stored with ${model}`);
	} finally {
		await client.end().catch(() => {});
	}
}

async function main(): Promise<void> {
	const targets: Array<[string, string]> = [
		["shared", env.get(sharedKey) ?? ""],
		["enterprise", env.get(enterpriseKey) ?? ""],
	];
	for (const [label, url] of targets) {
		if (!url) throw new Error(`${envFile} is missing ${sharedKey} or ${enterpriseKey}; run setup-connector first.`);
		await loadBranch(url, isTest ? `${label}-test` : label);
	}
}

main().catch((error) => {
	console.error("embed failed:", redact(error instanceof Error ? error.message : String(error), secrets));
	process.exitCode = 1;
});
