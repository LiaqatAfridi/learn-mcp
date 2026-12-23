import { env } from "cloudflare:workers";
import { createAuth, type AuthEnv } from "../../src/auth.ts";
import { handler } from "../../src/handler.ts";
import type { ServerIdentity } from "../../src/identity.ts";

// These are company ids, not secrets. They are the two companies seeded in
// step 4: one on the shared tier, one on the dedicated tier.
export const ORG_A = "gtVQ4WJANe5PoDWEcXRJ9eGSTfSvXCf7";
export const ORG_B = "I2oSh0C995rNYwXEZePwthomGCrEQrsB";
export const ORG_NEW = "org-new-member-test";
export const NEW_MEMBER: ServerIdentity = {
	orgId: ORG_NEW, userId: "user-new-member", role: "admin", tier: "shared",
};
// Mirrors the deployed D1: member.a's personal organization has no row in
// tenants, so selecting it must be refused rather than treated as shared.
export const PERSONAL_ORG = "xmOeVtaYP1ICTIsfC0WUTH9q7e3RrueD";
export const PERSONAL: ServerIdentity = {
	orgId: PERSONAL_ORG, userId: "user-a-member", role: "admin",
};

export const A_ADMIN: ServerIdentity = { orgId: ORG_A, userId: "user-a-admin", role: "admin", tier: "shared" };
export const A_MEMBER: ServerIdentity = { orgId: ORG_A, userId: "user-a-member", role: "member", tier: "shared" };
export const B_ADMIN: ServerIdentity = { orgId: ORG_B, userId: "user-b-admin", role: "admin", tier: "enterprise" };

const authSql = import.meta.glob<string>("../../migrations/*.sql", {
	eager: true,
	query: "?raw",
	import: "default",
});

function statements(sql: string): string[] {
	return sql
		.split(";")
		.map((part) => part.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
		.filter(Boolean);
}

let ready = false;

/** Apply the D1 schema and seed memberships into the local test D1. */
export async function setupLocalAuth(): Promise<void> {
	if (ready) return;
	for (const path of Object.keys(authSql).sort()) {
		for (const sql of statements(authSql[path]!)) await env.AUTH_DB.prepare(sql).run();
	}
	const now = "2026-12-21T00:00:00.000Z";
	const users = [
		["user-a-admin", "admin.a@step07-test.local", "Shared Admin"],
		["user-a-member", "member.a@step07-test.local", "Shared Member"],
		["user-b-admin", "admin.b@step07-test.local", "Enterprise Admin"],
		["user-new-member", "new.member@step07-test.local", "Invited Member"],
	];
	for (const [id, email, name] of users) {
		await env.AUTH_DB.prepare(
			`insert or ignore into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values (?, ?, ?, 1, ?, ?)`,
		).bind(id, name, email, now, now).run();
	}
	await env.AUTH_DB.prepare(
		`insert or ignore into organization (id, name, slug, "createdAt") values (?, ?, ?, ?)`,
	).bind(ORG_A, "Stockroom Shared Co", "shared-test", now).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into organization (id, name, slug, "createdAt") values (?, ?, ?, ?)`,
	).bind(ORG_B, "Stockroom Enterprise Co", "enterprise-test", now).run();
	const members: Array<[string, string, string, string]> = [
		["m-a-admin", ORG_A, "user-a-admin", "admin"],
		["m-a-member", ORG_A, "user-a-member", "member"],
		["m-b-admin", ORG_B, "user-b-admin", "admin"],
		["m-a-in-b", ORG_B, "user-a-member", "member"],
	];
	for (const [id, org, user, role] of members) {
		await env.AUTH_DB.prepare(
			`insert or ignore into member (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, ?, ?)`,
		).bind(id, org, user, role, now).run();
	}
	await env.AUTH_DB.prepare(
		`insert or ignore into tenants (org_id, tier, database_binding) values (?, 'shared', 'HYPERDRIVE')`,
	).bind(ORG_A).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into tenants (org_id, tier, database_binding) values (?, 'enterprise', 'ENTERPRISE_HYPERDRIVE')`,
	).bind(ORG_B).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into organization (id, name, slug, "createdAt") values (?, ?, ?, ?)`,
	).bind(ORG_NEW, "Invited Member's Company", "invited-new", now).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into member (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, ?, ?)`,
	).bind("m-new-own", ORG_NEW, "user-new-member", "admin", now).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into tenants (org_id, tier, database_binding) values (?, 'shared', 'HYPERDRIVE')`,
	).bind(ORG_NEW).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into organization (id, name, slug, "createdAt") values (?, ?, ?, ?)`,
	).bind(PERSONAL_ORG, "My Company", "personal-test", now).run();
	await env.AUTH_DB.prepare(
		`insert or ignore into member (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, ?, ?)`,
	).bind("m-a-personal", PERSONAL_ORG, "user-a-member", "admin", now).run();
	// Deliberately no tenants row for PERSONAL_ORG.
	ready = true;
}

export type ToolResult = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
	status?: number;
};

/** Call the real handler as a verified identity, re-checking membership in
 * D1 exactly as the deployed request path does. The database URL is the
 * NOBYPASSRLS connector URL for that company's test database. */
export async function callAs(
	identity: ServerIdentity,
	databaseUrl: string,
	name: string,
	args: Record<string, unknown>,
	id = 1,
): Promise<ToolResult> {
	await setupLocalAuth();
	const response = await handler.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
		}),
		{
			authInfo: { token: "fake-verified-token", clientId: "fake-client", scopes: [], extra: identity },
			databaseUrl,
			auth: createAuth(env as AuthEnv),
		},
	);
	if (response.status !== 200) {
		const body = await response.text();
		return {
			isError: true,
			status: response.status,
			content: [{ type: "text", text: body || `HTTP ${response.status}` }],
		};
	}
	const body = await response.text();
	const contentType = response.headers.get("content-type") ?? "";
	const messages = contentType.includes("text/event-stream")
		? body.split("\n").filter((line) => line.startsWith("data:"))
			.map((line) => JSON.parse(line.replace(/^data:\s?/, "")) as { id?: number; result?: ToolResult })
		: [JSON.parse(body) as { id?: number; result?: ToolResult }];
	const message = messages.find((candidate) => candidate.id === id) as
		| { id?: number; result?: ToolResult; error?: unknown }
		| undefined;
	if (message?.error) return { isError: true, content: [{ type: "text", text: JSON.stringify(message.error) }] };
	return message?.result ?? { isError: true, content: [{ type: "text", text: "No JSON-RPC reply" }] };
}

/** Send any JSON-RPC method through the real handler, as a verified user. */
export async function rpc(
	identity: ServerIdentity,
	method: string,
	params: Record<string, unknown> = {},
): Promise<Response> {
	await setupLocalAuth();
	return handler.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		}),
		{
			authInfo: { token: "fake-verified-token", clientId: "fake-client", scopes: [], extra: identity },
			databaseUrl: env.TEST_DATABASE_URL,
			auth: createAuth(env as AuthEnv),
		},
	);
}

export function textOf(result: ToolResult): string {
	return (result.content ?? []).map((item) => item.text ?? "").join("\n");
}

export const sharedTestUrl = (): string => env.TEST_DATABASE_URL;
export const enterpriseTestUrl = (): string => env.TEST_ENTERPRISE_DATABASE_URL;
