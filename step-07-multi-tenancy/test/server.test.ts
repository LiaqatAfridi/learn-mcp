import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { handler } from "../src/handler.ts";
import { cimdFetchClientMetadataResource } from "../src/cimd-fetcher.ts";

const MCP_URL = "https://example.com/mcp";
const MODERN_VERSION = "2026-07-28";
const MODERN_META = {
	"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
	"io.modelcontextprotocol/clientCapabilities": {},
};

/** A fake *verified* identity injected through the same seam production uses. */
type Identity = { orgId: string; userId: string; role?: string; tier?: "shared" | "enterprise" };
const TEST_IDENTITY: Identity = { orgId: "org-1", userId: "user-1", role: "member", tier: "shared" };

function authOptions(identity: Identity) {
	return {
		authInfo: {
			token: "fake-verified-token",
			clientId: "fake-client",
			scopes: ["mcp:read"],
			extra: identity,
		},
	};
}

type JsonRpcMessage = {
	id?: number;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
};

type ToolCallResult = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

async function sendRpc(
	id: number,
	method: string,
	params: Record<string, unknown>,
	identity: Identity = TEST_IDENTITY,
): Promise<JsonRpcMessage> {
	const response = await handler.fetch(
		new Request(MCP_URL, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
		}),
		authOptions(identity),
	);
	expect(response.status).toBe(200);
	const contentType = response.headers.get("content-type") ?? "";
	const body = await response.text();
	const messages: JsonRpcMessage[] = contentType.includes("text/event-stream")
		? body
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => JSON.parse(line.replace(/^data:\s?/, "")) as JsonRpcMessage)
		: [JSON.parse(body) as JsonRpcMessage];
	const message = messages.find((candidate) => candidate.id === id);
	if (!message) throw new Error(`No JSON-RPC reply with id ${id}`);
	return message;
}

async function callTool(
	id: number,
	name: string,
	args: Record<string, unknown>,
	identity: Identity = TEST_IDENTITY,
): Promise<ToolCallResult> {
	const message = await sendRpc(id, "tools/call", { name, arguments: args }, identity);
	if (message.error) throw new Error(message.error.message);
	return (message.result ?? {}) as ToolCallResult;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

it("exposes the three read-only sales tools and no SQL tool", async () => {
	const list = await sendRpc(1, "tools/list", {});
	const tools = (list.result as {
		tools: Array<{ name: string; description?: string; annotations?: { readOnlyHint?: boolean } }>;
	}).tools;
	const names = tools.map((tool) => tool.name);
	for (const expected of ["describe_schema", "answer_business_question", "compare_designs"]) {
		expect(names).toContain(expected);
		const tool = tools.find((candidate) => candidate.name === expected);
		expect(tool?.annotations?.readOnlyHint).toBe(true);
		expect(tool?.description).toContain("your company");
	}
	expect(names.some((name) => name.toLowerCase().includes("sql"))).toBe(false);
});

it("member gets the 403-style error from list_company_members", async () => {
	const member: Identity = { orgId: "org-1", userId: "member-1", role: "member", tier: "shared" };
	const result = await callTool(1, "list_company_members", {}, member);
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain("403 Forbidden");
});

it("admin gets the member list from list_company_members", async () => {
	const admin: Identity = { orgId: "org-1", userId: "admin-1", role: "admin", tier: "shared" };
	const result = await callTool(1, "list_company_members", {}, admin);
	expect(result.isError).toBeUndefined();
	expect(result.structuredContent).toEqual({
		orgId: "org-1",
		members: [{ userId: "admin-1", role: "admin" }],
	});
});

const unauthenticatedRequest = () =>
	new Request(MCP_URL, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "describe_schema", arguments: {} },
		}),
	});

it("/mcp with no token returns 401 with WWW-Authenticate pointing to protected-resource metadata", async () => {
	const response = await handler.fetch(unauthenticatedRequest());
	expect(response.status).toBe(401);
	const challenge = response.headers.get("www-authenticate");
	expect(challenge).toContain("Bearer");
	expect(challenge).toContain("resource_metadata=");
	expect(challenge).toContain("/.well-known/oauth-protected-resource");
});

it("a call with no verified identity is refused", async () => {
	const response = await handler.fetch(unauthenticatedRequest(), {
		authInfo: { token: "fake", clientId: "fake", scopes: [] },
	});
	expect(response.status).toBe(401);
	expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
});

const CIMD_URL = "https://chatgpt.com/oauth/client.json";

describe("CIMD fetcher redirect policy", () => {
	for (const status of [301, 302, 303, 307, 308]) {
		it(`refuses ${status} redirect`, async () => {
			vi.stubGlobal("fetch", async () => new Response(null, { status }));
			await expect(cimdFetchClientMetadataResource(CIMD_URL)).rejects.toThrow(/redirected/);
		});
	}
	it("accepts 304 Not Modified", async () => {
		vi.stubGlobal("fetch", async () => new Response(null, { status: 304 }));
		expect((await cimdFetchClientMetadataResource(CIMD_URL)).status).toBe(304);
	});
});
