import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

const MCP_URL = "https://example.com/mcp";

type ToolCallResult = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

type JsonRpcMessage = {
	id?: number;
	result?: ToolCallResult;
	error?: { code: number; message: string };
};

/**
 * Send one tools/call request to the Worker and return its JSON-RPC result.
 * The stateless handler answers either as JSON or as a single SSE frame, so
 * accept both.
 */
async function callTool(
	id: number,
	name: string,
	args: Record<string, unknown>,
): Promise<ToolCallResult> {
	const response = await exports.default.fetch(MCP_URL, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});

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
	if (message.error) throw new Error(message.error.message);

	return message.result ?? {};
}

it("keeps 20 concurrent greet calls separate", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `Customer ${index + 1}`);

	// Different names, all at once: this is where a server shared between
	// requests would hand one caller another caller's answer.
	const results = await Promise.all(
		names.map((name, index) => callTool(index + 1, "greet", { name })),
	);

	results.forEach((result, index) => {
		const expected = `Hello, ${names[index]}!`;
		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toEqual({ message: expected });
		expect(result.content?.[0]?.text).toBe(expected);
	});
});

it("returns the current time in a requested IANA time zone", async () => {
	const result = await callTool(1, "get_time", { timezone: "Asia/Karachi" });

	expect(result.isError).toBeUndefined();
	expect(result.structuredContent).toMatchObject({ timezone: "Asia/Karachi" });
	expect(result.structuredContent?.iso).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});

it("returns a clear, recoverable error for an unknown time zone", async () => {
	const result = await callTool(2, "get_time", { timezone: "Mars/Olympus" });

	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain("Unknown time zone");
});
