import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Notes live in Workers KV, bound as NOTES, never in a module-level variable.
// A Worker may answer two calls from two different copies (isolates), so state
// kept in memory would be missing on the next call. KV is shared by every copy.
const NOTE_PREFIX = "note:";

// A sortable note id: an inverted millisecond timestamp, then a random UUID.
// KV lists keys in lexicographic order, so this lists the newest notes first,
// and a cursor over that order stays stable while notes are added.
const NOTE_ID_PATTERN = /^\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const noteKind = z
	.enum(["call", "email", "meeting", "other"])
	.describe(
		"How the note was made: a call, an email, a meeting or another kind of note.",
	);

const noteSchema = z.object({
	id: z.string().describe("The note's id, used by get_note and delete_note."),
	title: z.string().describe("A short title for the note."),
	body: z.string().describe("The note's full text."),
	kind: noteKind,
	createdAt: z.iso.datetime().describe("When the note was created, in ISO 8601 format."),
});

const noteSummarySchema = z.object({
	id: z.string().describe("The note's id, used by get_note and delete_note."),
	title: z.string().describe("The note's title."),
	kind: noteKind,
	createdAt: z.iso.datetime().describe("When the note was created, in ISO 8601 format."),
});

// The summary a `list_notes` page is built from: KV stores it with each key,
// so a list costs one call and never reads the full note text.
type NoteMetadata = {
	title: string;
	kind: z.infer<typeof noteKind>;
	createdAt: string;
};

const listNotesInput = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("How many notes to return, from 1 to 50. Defaults to 20."),
	cursor: z
		.string()
		.min(1)
		.max(512)
		.optional()
		.describe(
			"Pass the nextCursor from the previous list_notes result to see the next page. Leave it out for the newest notes.",
		),
});

const listNotesOutput = z.object({
	notes: z.array(noteSummarySchema).describe("One page of note summaries, newest first."),
	nextCursor: z
		.string()
		.nullable()
		.describe("Pass this as cursor to see the next page, or null when there are no more notes."),
});

const getNoteInput = z.object({
	id: z
		.string()
		.regex(NOTE_ID_PATTERN, "Use the id exactly as list_notes returned it.")
		.describe("The id of the note to read, as returned by list_notes."),
});

const getNoteOutput = z.object({
	note: noteSchema,
});

const createNoteInput = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.describe("A short title, for example \"Karachi Foods wants a price list\"."),
	body: z
		.string()
		.trim()
		.min(1)
		.max(10_000)
		.describe("The note's full text, for example what was said on a call."),
	kind: noteKind.default("other"),
});

const createNoteOutput = z.object({
	note: noteSchema,
});

const deleteNoteInput = z.object({
	id: z
		.string()
		.regex(NOTE_ID_PATTERN, "Use the id exactly as list_notes returned it.")
		.describe("The id of the note to delete, as returned by list_notes."),
});

const deleteNoteOutput = z.object({
	deleted: z.literal(true).describe("True once the note is gone."),
	id: z.string().describe("The id of the note that was deleted."),
});

/** Build the id stored in KV: newest-first, and unique within a millisecond. */
function newNoteId(now: number): string {
	const inverted = String(9_999_999_999_999 - now).padStart(13, "0");
	return `${inverted}-${crypto.randomUUID()}`;
}

function noteKey(id: string): string {
	return `${NOTE_PREFIX}${id}`;
}

/**
 * A tool error: text the model can act on, marked as an error so it does not
 * report it as a normal answer. One string keeps every error consistent.
 */
function toolError(message: string) {
	return {
		content: [{ type: "text" as const, text: message }],
		isError: true,
	};
}

/**
 * Build a fresh MCP server for one request. It closes over `env` so the notes
 * tools can reach the NOTES binding; nothing is shared between requests.
 */
export function createServer(env: Env): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-02",
		version: "0.1.0",
	});

	server.registerTool(
		"list_notes",
		{
			title: "Show my notes",
			description:
				"Show my notes: return a page of short summaries (id, title, kind and date), newest first. Use it when the user asks to see, browse or list their notes, or when you need a note's id before calling get_note or delete_note. It returns no note text.",
			inputSchema: listNotesInput,
			outputSchema: listNotesOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ limit, cursor }) => {
			let page;
			try {
				page = await env.NOTES.list<NoteMetadata>({
					prefix: NOTE_PREFIX,
					limit,
					cursor,
				});
			} catch {
				// A cursor from an old page may no longer be valid. Say what to do
				// next instead of failing with an opaques KV error.
				return toolError(
					"That cursor could not be used. Call list_notes again without a cursor to start from the newest notes.",
				);
			}

			const notes = page.keys.flatMap(({ name, metadata }) =>
				metadata
					? [
							{
								id: name.slice(NOTE_PREFIX.length),
								title: metadata.title,
								kind: metadata.kind,
								createdAt: metadata.createdAt,
							},
						]
					: [],
			);

			const nextCursor = page.list_complete ? null : page.cursor;
			const summary =
				notes.length === 0
					? "There are no notes yet."
					: `Showing ${notes.length} note${notes.length === 1 ? "" : "s"}${
							nextCursor ? ". There are more notes: pass nextCursor to see them." : "."
						}`;

			return {
				content: [{ type: "text", text: summary }],
				structuredContent: { notes, nextCursor },
			};
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read a note: return one note's full title and text. Use it when the user asks what a specific note says, or wants the details of a note they picked from list_notes. If you do not have the note's id, call list_notes first.",
			inputSchema: getNoteInput,
			outputSchema: getNoteOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			let stored: unknown;
			try {
				stored = await env.NOTES.get(noteKey(id), "json");
			} catch {
				return toolError("That note could not be read. Try again, or call list_notes for the note's id.");
			}

			if (stored === null) {
				return toolError(
					`No note has the id "${id}". Call list_notes to see the notes that exist and their ids.`,
				);
			}

			const parsed = noteSchema.safeParse(stored);
			if (!parsed.success) {
				return toolError(
					`The note with id "${id}" is stored in an unexpected shape and cannot be read. Call list_notes to check it.`,
				);
			}

			const note = parsed.data;

			return {
				content: [{ type: "text", text: `Note "${note.title}":\n\n${note.body}` }],
				structuredContent: { note },
			};
		},
	);

	server.registerTool(
		"create_note",
		{
			title: "Save a note",
			description:
				"Save a note: store a title and text so the user can find it later. Use it when the user asks to save, write down, add or remember a note, such as what was said on a call with a customer. It returns the new note's id.",
			inputSchema: createNoteInput,
			outputSchema: createNoteOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ title, body, kind }) => {
			const now = Date.now();
			const id = newNoteId(now);
			const note = {
				id,
				title,
				body,
				kind,
				createdAt: new Date(now).toISOString(),
			};

			await env.NOTES.put(noteKey(id), JSON.stringify(note), {
				metadata: { title, kind, createdAt: note.createdAt } satisfies NoteMetadata,
			});

			return {
				content: [{ type: "text", text: `Saved note "${title}" with id ${id}.` }],
				structuredContent: { note },
			};
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Delete a note: permanently remove one note by its id. Use it only when the user explicitly asks to delete a specific note. If you do not have the note's id, call list_notes first, and confirm with the user before deleting.",
			inputSchema: deleteNoteInput,
			outputSchema: deleteNoteOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			const key = noteKey(id);
			let existing: unknown;
			try {
				existing = await env.NOTES.get(key, "json");
			} catch {
				return toolError("That note could not be read. Try again, or call list_notes for its id.");
			}

			if (existing === null) {
				return toolError(
					`No note has the id "${id}", so nothing was deleted. Call list_notes to see the notes that exist and their ids.`,
				);
			}

			await env.NOTES.delete(key);

			return {
				content: [{ type: "text", text: `Deleted the note with id ${id}.` }],
				structuredContent: { deleted: true, id },
			};
		},
	);

	return server;
}
