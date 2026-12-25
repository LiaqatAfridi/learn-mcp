import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { assertVectors, EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, TEST_EMBEDDING_MODEL } from "../src/embed.ts";

export type AiCredentials = { accountId: string; token: string };

/** Read Workers AI credentials from a git-ignored file outside the repo. The
 * name WORKERS_AI_API_TOKEN is deliberate: cf uses CLOUDFLARE_API_TOKEN from
 * the environment or .env for deploys, and this key is not that token. */
export function readAiCredentials(path = join(homedir(), "secrets", "step08-ai.env")): AiCredentials {
	if (!existsSync(path)) {
		throw new Error(`Workers AI credentials file is missing: ${path}`);
	}
	const values = new Map<string, string>();
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
		const eq = trimmed.indexOf("=");
		const raw = trimmed.slice(eq + 1).trim();
		values.set(trimmed.slice(0, eq).trim(), /^(['"]).*\1$/.test(raw) ? raw.slice(1, -1) : raw);
	}
	const accountId = values.get("WORKERS_AI_ACCOUNT_ID");
	const token = values.get("WORKERS_AI_API_TOKEN");
	if (!accountId || !token) throw new Error("WORKERS_AI_ACCOUNT_ID or WORKERS_AI_API_TOKEN is missing.");
	return { accountId, token };
}

/** Call bge-m3 on Workers AI through its REST API, in batches. Never logs the
 * token or the request body. */
export async function callWorkersAi(texts: string[], creds: AiCredentials): Promise<number[][]> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${EMBEDDING_MODEL}`;
	const vectors: number[][] = [];
	for (let start = 0; start < texts.length; start += 50) {
		const batch = texts.slice(start, start + 50);
		const response = await fetch(url, {
			method: "POST",
			headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ text: batch }),
		});
		const body = await response.json().catch(() => null) as {
			success?: boolean; errors?: Array<{ message?: string }>; result?: { data?: number[][] };
		} | null;
		if (!response.ok || !body?.success || !Array.isArray(body.result?.data)) {
			const message = body?.errors?.map((e) => e.message).join("; ") ?? `HTTP ${response.status}`;
			// Never include the token or URL in an error printed to the console.
			throw new Error(`Workers AI bge-m3 failed: ${message.replace(creds.token, "[redacted]")}`);
		}
		vectors.push(...body.result.data);
	}
	assertVectors(vectors, texts.length, EMBEDDING_MODEL);
	return vectors;
}

export function redact(text: string, secrets: string[]): string {
	let out = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted connection string]");
	for (const value of secrets) if (value) out = out.split(value).join("[redacted]");
	return out;
}

export { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, TEST_EMBEDDING_MODEL };
