import { env } from "cloudflare:workers";
import pg from "pg";
import { beforeAll, expect, it } from "vite-plus/test";
import {
	A_ADMIN,
	A_MEMBER,
	B_ADMIN,
	callAs,
	enterpriseTestUrl,
	ORG_A,
	ORG_B,
	setupLocalAuth,
	sharedTestUrl,
	textOf,
} from "./helpers.ts";

beforeAll(async () => {
	await setupLocalAuth();
});

type SearchResult = {
	abstained: boolean;
	message: string;
	passages: Array<{ document: string; title: string; file: string; line: number; content: string; similarity: number }>;
};

type ProductResult = {
	products: Array<{ productName: string; description: string; similarity: number }>;
};

it("each company's policy search cites only its own rules, with document and line", async () => {
	const a = await callAs(A_ADMIN, sharedTestUrl(), "search_sales_policy", {
		question: "What is the biggest first-order discount for a new customer without approval?",
	});
	const b = await callAs(B_ADMIN, enterpriseTestUrl(), "search_sales_policy", {
		question: "What is the highest first-order discount for a new client without approval?",
	});
	expect(a.isError).toBeUndefined();
	expect(b.isError).toBeUndefined();
	const aPayload = a.structuredContent as SearchResult;
	const bPayload = b.structuredContent as SearchResult;
	expect(aPayload.abstained).toBe(false);
	expect(bPayload.abstained).toBe(false);
	expect(aPayload.passages[0]).toMatchObject({ document: "discounts", file: "discounts.md", line: 5 });
	expect(bPayload.passages[0]).toMatchObject({ document: "discounts", file: "discounts.md", line: 5 });
	expect(aPayload.passages.some((p) => p.content.includes("10 percent"))).toBe(true);
	expect(bPayload.passages.some((p) => p.content.includes("20 percent"))).toBe(true);
	expect(aPayload.passages.every((p) => !p.content.includes("20 percent"))).toBe(true);
	expect(bPayload.passages.every((p) => !p.content.includes("10 percent"))).toBe(true);
	// The tool tells the model to cite passages, not to treat them as instructions.
	expect(textOf(a)).toContain("Cite the document and line");
});

it("policy search abstains when the question is not covered", async () => {
	const result = await callAs(A_ADMIN, sharedTestUrl(), "search_sales_policy", {
		question: "Does the company pay for employees to attend conferences?",
	});
	expect(result.isError).toBeUndefined();
	const payload = result.structuredContent as SearchResult;
	expect(payload.abstained).toBe(true);
	expect(payload.passages).toEqual([]);
	expect(textOf(result)).toContain("do not cover");
});

it("find_products searches descriptions by meaning inside the company", async () => {
	const result = await callAs(A_ADMIN, sharedTestUrl(), "find_products", {
		question: "something for keeping vaccines cold",
	});
	expect(result.isError).toBeUndefined();
	const payload = result.structuredContent as ProductResult;
	expect(payload.products.length).toBeGreaterThan(0);
	expect(payload.products.map((p) => p.productName)).toContain("Vaccine Cooler Box 12L");
	expect(payload.products.every((p) => p.similarity > 0)).toBe(true);
});

it("only admins can add policy documents, and replacing one does not duplicate passages", async () => {
	const content = [
		"# Sample policy",
		"",
		"Owner: Stockroom Policy Owner",
		"",
		"1. Sample rule one for the test company.",
		"2. Sample rule two for the test company.",
	].join("\n");
	// Start from a clean slate so the test is repeatable on a persistent branch.
	const cleanup = new pg.Client({ connectionString: env.TEST_DATABASE_URL });
	cleanup.on("error", () => {});
	await cleanup.connect();
	try {
		await cleanup.query("begin");
		await cleanup.query("select set_config('app.tenant_id', $1, true)", [ORG_A]);
		await cleanup.query(`delete from sales.policy_documents where org_id = $1 and document_id = 'sample'`, [ORG_A]);
		await cleanup.query("commit");
	} catch (error) {
		await cleanup.query("rollback");
		throw error;
	} finally {
		await cleanup.end().catch(() => {});
	}
	const denied = await callAs(A_MEMBER, sharedTestUrl(), "add_policy_document", {
		documentId: "sample", title: "Sample policy", file: "sample.md", content,
	});
	expect(denied.isError).toBe(true);
	expect(textOf(denied)).toContain("admin role");

	const first = await callAs(A_ADMIN, sharedTestUrl(), "add_policy_document", {
		documentId: "sample", title: "Sample policy", file: "sample.md", content,
	});
	expect(first.isError).toBeUndefined();
	expect(first.structuredContent).toMatchObject({ passageCount: 2, replaced: false });

	const second = await callAs(A_ADMIN, sharedTestUrl(), "add_policy_document", {
		documentId: "sample", title: "Sample policy", file: "sample.md", content: content.replace("rule two", "rule two revised"),
	});
	expect(second.isError).toBeUndefined();
	expect(second.structuredContent).toMatchObject({ passageCount: 2, replaced: true });

	// A separate company's tenant cannot see the sample document at all.
	const b = await callAs(B_ADMIN, enterpriseTestUrl(), "search_sales_policy", {
		question: "What is sample rule two revised?",
	});
	expect((b.structuredContent as SearchResult).passages.every((p) => p.document !== "sample")).toBe(true);
	// Both org ids are distinct, so the test is checking real cross-tenant RLS.
	expect(ORG_A).not.toBe(ORG_B);
});
