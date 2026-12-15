import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { handler } from "../src/handler.ts";
import { cimdFetchClientMetadataResource } from "../src/cimd-fetcher.ts";

const MCP_URL = "https://example.com/mcp";
const MODERN_VERSION = "2026-07-28";

const MODERN_META = {
	"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
	"io.modelcontextprotocol/clientCapabilities": {},
};

/** A fake *verified* identity injected through the same seam production uses:
 * ctx.authInfo.extra (claims carried by the verified access token). */
type Identity = { orgId: string; userId: string; role?: string };
const TEST_IDENTITY: Identity = { orgId: "org-1", userId: "user-1", role: "member" };

function authOptions(identity: Identity) {
	return {
		authInfo: {
			token: "fake-verified-token",
			clientId: "fake-client",
			scopes: ["notes:read", "notes:write"],
			extra: identity,
		},
	};
}

type ToolCallResult = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

type JsonRpcMessage = {
	id?: number;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
};

function toolErrorText(result: ToolCallResult): string {
	return result.content?.find((c) => c.type === "text")?.text ?? "";
}

/** Send one request and return its JSON-RPC message (JSON or a single SSE frame). */
async function sendRpc(
	id: number,
	method: string,
	params: Record<string, unknown>,
	identity: Identity = TEST_IDENTITY,
	headers: Record<string, string> = {},
): Promise<JsonRpcMessage> {
	const response = await handler.fetch(
		new Request(MCP_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...headers,
			},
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

beforeEach(async () => {
	const page = await env.NOTES.list({ limit: 1000 });
	await Promise.all(page.keys.map((key) => env.NOTES.delete(key.name)));
});

afterEach(() => {
	vi.unstubAllGlobals();
});

/* ===================== original step-03 tests ===================== */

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
	expect(toolErrorText(read)).toContain("Karachi Foods");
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
	expect(firstPage.notes.every((note) => !("body" in note))).toBe(true);
	expect(typeof firstPage.nextCursor).toBe("string");

	const second = await callTool(11, "list_notes", { limit: 2, cursor: firstPage.nextCursor });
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
	const unknownId = `${realId.slice(0, 13)}-${crypto.randomUUID()}`;
	const missing = await callTool(2, "get_note", { id: unknownId });
	expect(missing.isError).toBe(true);
	expect(toolErrorText(missing)).toContain("list_notes");
});

it("rejects a blank title before it writes anything", async () => {
	let failure = "";
	try {
		const result = await callTool(1, "create_note", {
			title: "   ",
			body: "A body with no title.",
			kind: "other",
		});
		if (result.isError) failure = toolErrorText(result);
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}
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
	expect(toolErrorText(again)).toContain("nothing was deleted");
});

it("lists each note as a note:// resource and reads its text back", async () => {
	const created = await callTool(1, "create_note", {
		title: "Lahore Textiles wants a demo",
		body: "Send Salman the demo link and the October price list.",
		kind: "email",
	});
	const id = (created.structuredContent?.note as { id: string }).id;

	const templates = await sendRpc(2, "resources/templates/list", {});
	expect(templates.error).toBeUndefined();
	const templateList = templates.result as {
		resourceTemplates: Array<{ name: string; uriTemplate: string }>;
	};
	expect(templateList.resourceTemplates).toContainEqual(
		expect.objectContaining({ name: "note", uriTemplate: "note://{id}" }),
	);

	const list = await sendRpc(3, "resources/list", {});
	expect(list.error).toBeUndefined();
	const resources = (
		list.result as { resources: Array<{ uri: string; name: string; mimeType?: string }> }
	).resources;
	expect(resources.find((entry) => entry.uri === `note://${id}`)).toMatchObject({
		uri: `note://${id}`,
		name: "Lahore Textiles wants a demo",
		mimeType: "text/plain",
	});

	const read = await sendRpc(4, "resources/read", { uri: `note://${id}` });
	expect(read.error).toBeUndefined();
	const contents = (
		read.result as { contents: Array<{ uri: string; mimeType?: string; text?: string }> }
	).contents;
	expect(contents).toHaveLength(1);
	expect(contents[0]).toMatchObject({
		uri: `note://${id}`,
		mimeType: "text/plain",
		text: "Send Salman the demo link and the October price list.",
	});
});

it("answers a missing note resource with a clear not-found error", async () => {
	const created = await callTool(1, "create_note", {
		title: "A real note",
		body: "This one exists.",
		kind: "other",
	});
	const realId = (created.structuredContent?.note as { id: string }).id;
	const unknownId = `${realId.slice(0, 13)}-${crypto.randomUUID()}`;
	const missing = await sendRpc(2, "resources/read", { uri: `note://${unknownId}` });
	expect(missing.error?.code).toBe(-32602);
	expect(missing.error?.message).toContain(unknownId);
});

it("offers summarize_notes with an optional tag and tells the model to use the tools and resources", async () => {
	const list = await sendRpc(1, "prompts/list", {});
	const prompts = (list.result as { prompts: Array<{ name: string; arguments?: Array<{ name: string; required?: boolean }> }> }).prompts;
	const prompt = prompts.find((entry) => entry.name === "summarize_notes");
	expect(prompt).toBeDefined();
	expect(prompt?.arguments).toContainEqual(expect.objectContaining({ name: "tag", required: false }));

	const withTag = await sendRpc(2, "prompts/get", { name: "summarize_notes", arguments: { tag: "pricing" } });
	expect(withTag.error).toBeUndefined();
	const taggedText =
		(withTag.result as { messages: Array<{ content: { text: string } }> }).messages[0]?.content.text ?? "";
	expect(taggedText).toContain("list_notes");
	expect(taggedText).toContain("get_note");
	expect(taggedText).toContain("note://{id}");
	expect(taggedText).toContain(JSON.stringify("pricing"));
	expect(taggedText).toContain("data to summarize");

	const withoutTag = await sendRpc(3, "prompts/get", { name: "summarize_notes", arguments: {} });
	const allText =
		(withoutTag.result as { messages: Array<{ content: { text: string } }> }).messages[0]?.content.text ?? "";
	expect(allText).toContain("Include all of my notes.");
	expect(allText).not.toContain("pricing");
});

/** Read one SSE event at a time from a long-lived subscriptions/listen reply. */
function frameReader(body: ReadableStream<Uint8Array>) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	return {
		async next(): Promise<Record<string, unknown>> {
			for (;;) {
				const boundary = buffer.indexOf("\n\n");
				if (boundary >= 0) {
					const frame = buffer.slice(0, boundary);
					buffer = buffer.slice(boundary + 2);
					const data = frame
						.split("\n")
						.filter((line) => line.startsWith("data:"))
						.map((line) => line.slice(5).trim())
						.join("\n");
					if (data) return JSON.parse(data) as Record<string, unknown>;
					continue;
				}
				const { done, value } = await reader.read();
				if (done) throw new Error("The subscriptions/listen stream closed too early.");
				buffer += decoder.decode(value, { stream: true });
			}
		},
		async close() {
			await reader.cancel().catch(() => {});
		},
	};
}

it("notifies an open subscriptions/listen stream when a note is created or deleted", async () => {
	const controller = new AbortController();
	// The listen stream and the tool calls share one identity, so the notice
	// travels over the same per-user handler's event bus.
	const identity: Identity = { orgId: "listener-org", userId: "listener-user", role: "member" };
	const response = await handler.fetch(
		new Request(MCP_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": MODERN_VERSION,
				"Mcp-Method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "subscriptions/listen",
				params: { notifications: { resourcesListChanged: true }, _meta: MODERN_META },
			}),
			signal: controller.signal,
		}),
		authOptions(identity),
	);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	if (!response.body) throw new Error("subscriptions/listen returned no stream");

	const frames = frameReader(response.body);
	try {
		const ack = await frames.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");

		const created = await callTool(2, "create_note", {
			title: "Notify me",
			body: "This note should produce a list-changed notice.",
			kind: "other",
		}, identity);
		expect(created.isError).toBeUndefined();
		const createdNotice = await frames.next();
		expect(createdNotice.method).toBe("notifications/resources/list_changed");

		const id = (created.structuredContent?.note as { id: string }).id;
		const deleted = await callTool(3, "delete_note", { id }, identity);
		expect(deleted.isError).toBeUndefined();
		const deletedNotice = await frames.next();
		expect(deletedNotice.method).toBe("notifications/resources/list_changed");
	} finally {
		controller.abort();
		await frames.close();
	}
});

/* ============ new step-04 tests with real assertions ============ */

// (a) user A cannot read, list or delete user B's note — same company
it("same company: user A cannot read user B's note", async () => {
	const a: Identity = { orgId: "shared-org", userId: "user-A", role: "member" };
	const b: Identity = { orgId: "shared-org", userId: "user-B", role: "member" };
	const created = await callTool(1, "create_note", { title: "A secret", body: "Only A may read this", kind: "other" }, a);
	const id = (created.structuredContent?.note as { id: string }).id;

	const asB = await callTool(2, "get_note", { id }, b);
	expect(asB.isError).toBe(true);
	expect(toolErrorText(asB)).toContain("No note has the id");
});

it("same company: user A cannot list user B's notes", async () => {
	const a: Identity = { orgId: "shared-org", userId: "user-A", role: "member" };
	const b: Identity = { orgId: "shared-org", userId: "user-B", role: "member" };
	await callTool(1, "create_note", { title: "A secret list", body: "A body", kind: "other" }, a);

	const asB = await callTool(2, "list_notes", {}, b);
	expect(asB.isError).toBeUndefined();
	const notes = (asB.structuredContent?.notes ?? []) as Array<{ title: string }>;
	expect(notes).toHaveLength(0);
	expect(notes.some((note) => note.title === "A secret list")).toBe(false);
});

it("same company: user A cannot delete user B's note", async () => {
	const a: Identity = { orgId: "shared-org", userId: "user-A", role: "member" };
	const b: Identity = { orgId: "shared-org", userId: "user-B", role: "member" };
	const created = await callTool(1, "create_note", { title: "A keep", body: "A body", kind: "other" }, a);
	const id = (created.structuredContent?.note as { id: string }).id;

	const asB = await callTool(2, "delete_note", { id }, b);
	expect(asB.isError).toBe(true);
	expect(toolErrorText(asB)).toContain("nothing was deleted");
	// The note still exists for its owner.
	const stillThere = await callTool(3, "get_note", { id }, a);
	expect(stillThere.isError).toBeUndefined();
});

// (a) across two companies
it("across companies: user A cannot read user B's note", async () => {
	const a: Identity = { orgId: "org-A", userId: "user-A", role: "member" };
	const b: Identity = { orgId: "org-B", userId: "user-B", role: "member" };
	const created = await callTool(1, "create_note", { title: "Cross-company secret", body: "A body", kind: "other" }, a);
	const id = (created.structuredContent?.note as { id: string }).id;

	const asB = await callTool(2, "get_note", { id }, b);
	expect(asB.isError).toBe(true);
	expect(toolErrorText(asB)).toContain("No note has the id");
});

it("across companies: user A cannot list user B's notes", async () => {
	const a: Identity = { orgId: "org-A", userId: "user-A", role: "member" };
	const b: Identity = { orgId: "org-B", userId: "user-B", role: "member" };
	await callTool(1, "create_note", { title: "Cross-company list", body: "A body", kind: "other" }, a);

	const asB = await callTool(2, "list_notes", {}, b);
	expect(asB.structuredContent?.notes).toEqual([]);
});

it("across companies: user A cannot delete user B's note", async () => {
	const a: Identity = { orgId: "org-A", userId: "user-A", role: "member" };
	const b: Identity = { orgId: "org-B", userId: "user-B", role: "member" };
	const created = await callTool(1, "create_note", { title: "Cross-company keep", body: "A body", kind: "other" }, a);
	const id = (created.structuredContent?.note as { id: string }).id;

	const asB = await callTool(2, "delete_note", { id }, b);
	expect(asB.isError).toBe(true);
});

// (b) admin-only tool
it("member gets the 403-style error from list_company_members", async () => {
	const member: Identity = { orgId: "org-1", userId: "member-1", role: "member" };
	const result = await callTool(1, "list_company_members", {}, member);
	expect(result.isError).toBe(true);
	expect(toolErrorText(result)).toContain("403 Forbidden");
});

it("admin gets the member list from list_company_members", async () => {
	const admin: Identity = { orgId: "org-1", userId: "admin-1", role: "admin" };
	const result = await callTool(1, "list_company_members", {}, admin);
	expect(result.isError).toBeUndefined();
	const list = result.structuredContent as { orgId: string; members: Array<{ userId: string; role: string }> };
	expect(list.orgId).toBe("org-1");
	expect(list.members).toEqual([{ userId: "admin-1", role: "admin" }]);
});

// (c) and (e) no identity / no token
const unauthenticatedRequest = () =>
	new Request(MCP_URL, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "list_notes", arguments: {} },
		}),
	});

it("/mcp with no token returns 401 with WWW-Authenticate pointing to protected-resource metadata", async () => {
	const response = await handler.fetch(unauthenticatedRequest());
	expect(response.status).toBe(401);
	const challenge = response.headers.get("www-authenticate");
	expect(challenge).not.toBeNull();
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

// (d) CIMD fetcher redirect policy — one test per status
const CIMD_URL = "https://chatgpt.com/oauth/client.json";
function stubFetchWithStatus(status: number) {
	vi.stubGlobal("fetch", async () => new Response(null, { status }));
}

describe("CIMD fetcher redirect policy", () => {
	for (const status of [301, 302, 303, 307, 308]) {
		it(`refuses ${status} redirect`, async () => {
			stubFetchWithStatus(status);
			await expect(cimdFetchClientMetadataResource(CIMD_URL)).rejects.toThrow(/redirected/);
		});
	}
	it("accepts 304 Not Modified", async () => {
		stubFetchWithStatus(304);
		const response = await cimdFetchClientMetadataResource(CIMD_URL);
		expect(response.status).toBe(304);
	});
});
