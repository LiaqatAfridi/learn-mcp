import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const greetInput = z.object({
	name: z
		.string()
		.min(1)
		.max(80)
		.describe("The name of the person to greet, for example \"Ada\"."),
});

const greetOutput = z.object({
	message: z.string().describe("The greeting, for example \"Hello, Ada!\"."),
});

const getTimeInput = z.object({
	timezone: z
		.string()
		.min(1)
		.max(64)
		.optional()
		.describe(
			"An IANA time zone name, for example \"Asia/Karachi\" or \"America/New_York\". Defaults to \"UTC\".",
		),
});

const getTimeOutput = z.object({
	timezone: z.string().describe("The time zone the time was read in."),
	iso: z.string().describe("The current time in ISO 8601 format, in UTC."),
	formatted: z.string().describe("The current time written out for a person to read."),
});

/**
 * Build a fresh MCP server for one request.
 *
 * The handler calls this for every request, so nothing here is shared between
 * requests. Never move this server to module scope: a Worker isolate serves
 * many users, and their requests would then share one server.
 */
export function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "0.1.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet a person",
			description:
				"Return a friendly greeting for a person by name. Use it when the user asks you to greet, welcome or say hello to someone.",
			inputSchema: greetInput,
			outputSchema: greetOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const message = `Hello, ${name}!`;
			return {
				content: [{ type: "text", text: message }],
				structuredContent: { message },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Return the current date and time in a time zone. Use it for any question about the current time or date, such as \"what time is it in Lahore?\". Takes an IANA time zone name; defaults to UTC.",
			inputSchema: getTimeInput,
			outputSchema: getTimeOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const zone = timezone?.trim() || "UTC";
			const now = new Date();

			let formatted: string;
			try {
				formatted = new Intl.DateTimeFormat("en-US", {
					timeZone: zone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(now);
			} catch {
				// A client can send any string, so answer with a clear, recoverable
				// error instead of throwing an opaque one.
				return {
					content: [
						{
							type: "text",
							text: `Unknown time zone "${zone}". Use an IANA time zone name such as "Asia/Karachi" or "UTC".`,
						},
					],
					isError: true,
				};
			}

			const payload = {
				timezone: zone,
				iso: now.toISOString(),
				formatted,
			};

			return {
				content: [{ type: "text", text: `It is ${formatted} in ${zone}.` }],
				structuredContent: payload,
			};
		},
	);

	return server;
}
