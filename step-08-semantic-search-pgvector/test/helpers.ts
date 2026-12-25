import { env } from "cloudflare:workers";
import { handler } from "../src/handler.ts";
import type { ServerIdentity } from "../src/identity.ts";

export const OURS: ServerIdentity = {
	orgId: "demo", userId: "user-demo", role: "member", tier: "shared",
};
export const OTHERS: ServerIdentity = {
	orgId: "org-other-test", userId: "user-other", role: "member", tier: "shared",
};
export const ENTERPRISE: ServerIdentity = {
	orgId: "step08-enterprise-co", userId: "user-enterprise", role: "admin", tier: "enterprise",
};
export const OTHER_ORDER = "SO-OTHER-1";

export type ToolResult = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

/** Call the real MCP handler as a verified identity against the Neon test branch. */
export async function callTool(
	id: number,
	name: string,
	args: Record<string, unknown>,
	identity: ServerIdentity = OURS,
): Promise<ToolResult> {
	const url = env.TEST_DATABASE_URL;
	if (!url) throw new Error("TEST_DATABASE_URL is missing: run setup-connector for test.");
	const response = await handler.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
		}),
		{
			authInfo: {
				token: "fake-verified-token",
				clientId: "fake-client",
				scopes: ["mcp:read"],
				extra: identity,
			},
			databaseUrl: url,
		},
	);
	const body = await response.text();
	const contentType = response.headers.get("content-type") ?? "";
	const messages = contentType.includes("text/event-stream")
		? body.split("\n").filter((line) => line.startsWith("data:"))
			.map((line) => JSON.parse(line.replace(/^data:\s?/, "")) as { id?: number; result?: ToolResult })
		: [JSON.parse(body) as { id?: number; result?: ToolResult }];
	const message = messages.find((candidate) => candidate.id === id) as
		| { id?: number; result?: ToolResult; error?: unknown }
		| undefined;
	if (!message) throw new Error(`No JSON-RPC reply with id ${id}`);
	if (message.error) {
		return { isError: true, content: [{ type: "text", text: JSON.stringify(message.error) }] };
	}
	return message.result ?? {};
}

export function textOf(result: ToolResult): string {
	return (result.content ?? []).map((item) => item.text ?? "").join("\n");
}
