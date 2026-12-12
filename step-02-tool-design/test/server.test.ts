import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it } from "vite-plus/test";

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

/** Start each test from an empty namespace, so pages and counts are exact. */
beforeEach(async () => {
	const page = await env.NOTES.list({ limit: 1000 });
	await Promise.all(page.keys.map((key) => env.NOTES.delete(key.name)));
});

it("saves a note and reads its full text back by id", async () => {
	const created = await callTool(1, "create_note", {
		title: "Karachi Foods wants a price list",
		body: "Called Ali. He wants the new price list by Friday.",
		kind: "call",
	});

	expect(created.isError).toBeUndefined();
	const note = created.structuredContent?.note as { id: string; createdAt: string };
	expect(note.id).toMatch(/^\d{13}-[0-9a-f-]{36}$/i);
	expect(note.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

	const read = await callTool(2, "get_note", { id: note.id });

	expect(read.isError).toBeUndefined();
	expect(read.structuredContent?.note).toMatchObject({
		id: note.id,
		title: "Karachi Foods wants a price list",
		body: "Called Ali. He wants the new price list by Friday.",
		kind: "call",
	});
	expect(read.content?.[0]?.text).toContain("Called Ali.");
});

it("lists short summaries, pages them with a cursor and leaves bodies out", async () => {
	const titles = ["Oldest note", "Middle note", "Newest note"];
	for (const [index, title] of titles.entries()) {
		const created = await callTool(index + 1, "create_note", {
			title,
			body: `Body of ${title}`,
			kind: "other",
		});
		expect(created.isError).toBeUndefined();
	}

	const first = await callTool(10, "list_notes", { limit: 2 });
	const firstPage = first.structuredContent as {
		notes: Array<Record<string, unknown>>;
		nextCursor: string | null;
	};

	expect(first.isError).toBeUndefined();
	expect(firstPage.notes).toHaveLength(2);
	expect(firstPage.notes.map((note) => note.title)).toEqual(["Newest note", "Middle note"]);
	// A summary carries no note text: get_note is the one place it comes from.
	expect(firstPage.notes.every((note) => !("body" in note))).toBe(true);
	expect(typeof firstPage.nextCursor).toBe("string");

	const second = await callTool(11, "list_notes", {
		limit: 2,
		cursor: firstPage.nextCursor,
	});
	const secondPage = second.structuredContent as {
		notes: Array<Record<string, unknown>>;
		nextCursor: string | null;
	};

	expect(second.isError).toBeUndefined();
	expect(secondPage.notes.map((note) => note.title)).toEqual(["Oldest note"]);
	expect(secondPage.nextCursor).toBeNull();
});

it("tells the model how to recover from an unknown note id", async () => {
	const real = await callTool(1, "create_note", {
		title: "A real note",
		body: "This one exists.",
		kind: "other",
	});
	const realId = (real.structuredContent?.note as { id: string }).id;
	// Same shape as a real id, but one that was never saved.
	const unknownId = `${realId.slice(0, 13)}-${crypto.randomUUID()}`;

	const missing = await callTool(2, "get_note", { id: unknownId });

	expect(missing.isError).toBe(true);
	expect(missing.content?.[0]?.text).toContain("list_notes");
});

it("rejects a blank title before it writes anything", async () => {
	let failure = "";

	try {
		const result = await callTool(1, "create_note", {
			title: "   ",
			body: "A body with no title.",
			kind: "other",
		});
		if (result.isError) failure = result.content?.[0]?.text ?? "";
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}

	// The schema refuses the call (as a tool error or as invalid params), and
	// no half-written note is left behind.
	expect(failure).toContain("title");
	const page = await env.NOTES.list();
	expect(page.keys).toHaveLength(0);
});

it("deletes a note once and reports the second delete as nothing removed", async () => {
	const created = await callTool(1, "create_note", {
		title: "Delete me",
		body: "This note is going away.",
		kind: "other",
	});
	const id = (created.structuredContent?.note as { id: string }).id;

	const deleted = await callTool(2, "delete_note", { id });
	expect(deleted.isError).toBeUndefined();
	expect(deleted.structuredContent).toEqual({ deleted: true, id });

	const gone = await callTool(3, "get_note", { id });
	expect(gone.isError).toBe(true);

	const again = await callTool(4, "delete_note", { id });
	expect(again.isError).toBe(true);
	expect(again.content?.[0]?.text).toContain("nothing was deleted");
});
