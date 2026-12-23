import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, expect, it } from "vite-plus/test";
import {
	A_ADMIN,
	A_MEMBER,
	B_ADMIN,
	callAs,
	enterpriseTestUrl,
	NEW_MEMBER,
	ORG_A,
	ORG_B,
	ORG_NEW,
	PERSONAL,
	PERSONAL_ORG,
	rpc,
	setupLocalAuth,
	sharedTestUrl,
	textOf,
} from "./helpers.ts";

const { Client } = pg;

beforeAll(async () => {
	await setupLocalAuth();
});

type Order = { orderId: string };
type Orders = { orders: Order[] };

it("each company sees only its own orders on its own database", async () => {
	const a = await callAs(A_ADMIN, sharedTestUrl(), "list_orders", { limit: 50 });
	const b = await callAs(B_ADMIN, enterpriseTestUrl(), "list_orders", { limit: 50 });
	expect(a.isError).toBeUndefined();
	expect(b.isError).toBeUndefined();
	const aOrders = (a.structuredContent as Orders).orders;
	const bOrders = (b.structuredContent as Orders).orders;
	expect(aOrders.length).toBeGreaterThan(0);
	expect(bOrders.length).toBeGreaterThan(0);
	expect(aOrders.every((order) => order.orderId.startsWith("SO-A-"))).toBe(true);
	expect(bOrders.every((order) => order.orderId.startsWith("SO-B-"))).toBe(true);
	// The full payload is in the text block, not just a summary.
	expect(textOf(a)).toContain("SO-A-SO-1001");
	expect(textOf(b)).toContain("SO-B-SO-1001");
});

it("a guessed order id from the other company is not found", async () => {
	const result = await callAs(A_ADMIN, sharedTestUrl(), "get_order", { orderId: "SO-B-SO-1001" });
	expect(result.isError).toBe(true);
	expect(textOf(result)).toContain("Order not found");
});

it("company settings are cached under a company-scoped key, never a bare one", async () => {
	const update = await callAs(A_ADMIN, sharedTestUrl(), "update_company_settings", { currency: "PKR" });
	expect(update.isError).toBeUndefined();
	const a = await callAs(A_ADMIN, sharedTestUrl(), "get_company_settings", {});
	const b = await callAs(B_ADMIN, enterpriseTestUrl(), "get_company_settings", {});
	expect(a.structuredContent).toMatchObject({ orgId: ORG_A, currency: "PKR" });
	expect(b.structuredContent).toMatchObject({ orgId: ORG_B });
	expect((b.structuredContent as { currency: string }).currency).not.toBe("PKR");
	expect(textOf(a)).toContain("PKR");
});

it("a tool argument naming another company is rejected", async () => {
	const result = await callAs(A_ADMIN, sharedTestUrl(), "get_company_settings", { orgId: ORG_B });
	expect(result.isError).toBe(true);
});

it("a removed member loses access on the next call", async () => {
	await env.AUTH_DB.prepare(`delete from member where id = ?`).bind("m-a-member").run();
	try {
		const result = await callAs(A_MEMBER, sharedTestUrl(), "list_orders", {});
		expect(result.isError).toBe(true);
		expect(result.status).toBe(401);
	} finally {
		await env.AUTH_DB.prepare(
			`insert or ignore into member (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, ?, ?)`,
		).bind("m-a-member", ORG_A, "user-a-member", "member", "2026-12-21T00:00:00.000Z").run();
	}
});

it("a demoted admin loses admin tools on the next call", async () => {
	await env.AUTH_DB.prepare(`update member set role = 'member' where id = ?`).bind("m-a-admin").run();
	try {
		const result = await callAs(A_ADMIN, sharedTestUrl(), "update_company_settings", { currency: "USD" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("403 Forbidden");
	} finally {
		await env.AUTH_DB.prepare(`update member set role = 'admin' where id = ?`).bind("m-a-admin").run();
	}
});

it("an admin invites a colleague and only the matching verified email accepts", async () => {
	const invite = await callAs(A_ADMIN, sharedTestUrl(), "invite_member", {
		email: "new.member@step07-test.local", role: "member",
	});
	expect(invite.isError).toBeUndefined();
	const invitationId = (invite.structuredContent as { invitationId: string }).invitationId;
	expect(textOf(invite)).toContain("No email is sent");

	const wrong = await callAs(A_MEMBER, sharedTestUrl(), "accept_invitation", { invitationId });
	expect(wrong.isError).toBe(true);
	expect(textOf(wrong)).toContain("different verified email");

	const accepted = await callAs(NEW_MEMBER, sharedTestUrl(), "accept_invitation", { invitationId });
	expect(accepted.isError).toBeUndefined();
	expect(accepted.structuredContent).toMatchObject({ status: "accepted", orgId: ORG_A });

	const before = await callAs(NEW_MEMBER, sharedTestUrl(), "list_my_companies", {});
	expect(JSON.stringify(before.structuredContent)).toContain(ORG_A);

	const removed = await callAs(A_ADMIN, sharedTestUrl(), "remove_member", { email: "new.member@step07-test.local" });
	expect(removed.isError).toBeUndefined();
	const after = await callAs(NEW_MEMBER, sharedTestUrl(), "list_my_companies", {});
	expect(JSON.stringify(after.structuredContent)).not.toContain(ORG_A);
	expect(JSON.stringify(after.structuredContent)).toContain(ORG_NEW);
});

it("members are refused admin-only company tools", async () => {
	const invite = await callAs(A_MEMBER, sharedTestUrl(), "invite_member", {
		email: "another@step07-test.local", role: "member",
	});
	expect(invite.isError).toBe(true);
	expect(textOf(invite)).toContain("403 Forbidden");
	const remove = await callAs(A_MEMBER, sharedTestUrl(), "remove_member", { email: "member.a@step07-test.local" });
	expect(remove.isError).toBe(true);
	expect(textOf(remove)).toContain("403 Forbidden");
});

it("a company with no tenants row can still connect and list companies, but its data tools are refused", async () => {
	// Connecting must succeed: the refusal belongs on tool calls, not on the
	// handshake, otherwise a multi-company user can never switch companies.
	const connect = await rpc(PERSONAL, "tools/list", {});
	expect(connect.status).toBe(200);
	expect(await connect.text()).toContain("list_my_companies");

	const picker = await callAs(PERSONAL, sharedTestUrl(), "list_my_companies", {});
	expect(picker.isError).toBeUndefined();
	type Company = { orgId: string; available: boolean; tier: string };
	const companies = (picker.structuredContent as { companies: Company[] }).companies;
	expect(companies.find((company) => company.orgId === PERSONAL_ORG)).toMatchObject({
		available: false, tier: "unavailable",
	});
	expect(companies.find((company) => company.orgId === ORG_A)?.available).toBe(true);

	const selected = await callAs(PERSONAL, sharedTestUrl(), "list_orders", {});
	expect(selected.isError).toBe(true);
	expect(textOf(selected)).toContain("no tenancy record");
	expect(textOf(selected)).toContain("shared tier is never assumed");
});

it("both test databases connect as a NOBYPASSRLS role", async () => {
	for (const url of [sharedTestUrl(), enterpriseTestUrl()]) {
		const client = new Client({ connectionString: url });
		client.on("error", () => {});
		await client.connect();
		try {
			const { rows } = await client.query<{ rolbypassrls: boolean }>(
				"select rolbypassrls from pg_catalog.pg_roles where rolname = 'learn_mcp_connector'",
			);
			expect(rows[0]?.rolbypassrls).toBe(false);
		} finally {
			await client.end().catch(() => {});
		}
	}
});
