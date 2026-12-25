import { env } from "cloudflare:workers";
import { makeSignature } from "better-auth/crypto";
import { beforeAll, expect, it } from "vite-plus/test";
import worker from "../src/index.ts";
import { createAuth, type AuthEnv } from "../src/auth.ts";
import schema from "../migrations/0001_better_auth_schema.sql?raw";

const TEST_SECRET = "pages-test-secret-at-least-32-chars-long";
const authEnv: AuthEnv = { BETTER_AUTH_SECRET: TEST_SECRET, AUTH_DB: env.AUTH_DB };
const workerEnv = { ...env, BETTER_AUTH_SECRET: TEST_SECRET } as Env;
const ctx = {} as ExecutionContext;

// Each test file gets an isolated D1 simulation; apply the committed schema.
beforeAll(async () => {
	await env.AUTH_DB.exec(schema);
});

/** Build a signed query the way Better Auth's authorize endpoint does:
 * base params + ba_param names, canonicalised and signed with the secret. */
async function signedOAuthQuery(): Promise<string> {
	const params = new URLSearchParams({
		response_type: "code",
		client_id: "https://chatgpt.com/oauth/client.json",
		redirect_uri: "https://chatgpt.com/callback",
		scope: "openid profile",
		exp: String(Math.floor(Date.now() / 1000) + 600),
	});
	for (const key of ["response_type", "client_id", "redirect_uri", "scope", "exp"]) {
		params.append("ba_param", key);
	}
	const canonical = new URLSearchParams(
		[...params.entries()].sort(([a, av], [b, bv]) =>
			a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
		),
	);
	params.set("sig", await makeSignature(canonical.toString(), TEST_SECRET));
	return params.toString();
}

it("GET /login returns 200 HTML with sign-in and create-account forms", async () => {
	const response = await worker.fetch(
		new Request("https://example.com/login?response_type=code&client_id=https%3A%2F%2Fchatgpt.com%2Fclient.json&prompt=consent"),
		workerEnv,
		ctx,
	);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("text/html");
	const html = await response.text();
	expect(html).toContain("Sign in");
	expect(html).toContain("Create account");
	expect(html).toContain('name="oauth_query"');
	expect(html).toContain("response_type=code");
});

it("GET /consent returns 200 HTML with the client, redirect host and scopes", async () => {
	const query = await signedOAuthQuery();
	const response = await worker.fetch(new Request(`https://example.com/consent?${query}`), workerEnv, ctx);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("text/html");
	const html = await response.text();
	expect(html).toContain("chatgpt.com/oauth/client.json");
	expect(html).toContain("chatgpt.com");
	expect(html).toContain("openid profile");
	expect(html).toContain("Allow");
	expect(html).toContain("Deny");
});

it("first sign-up creates a personal company with the user as admin", async () => {
	const auth = createAuth(authEnv);
	const email = `company-${crypto.randomUUID()}@example.com`;
	const result = await auth.api.signUpEmail({
		body: { name: "Company Owner", email, password: "correct-password-123" },
	});
	const context = await auth.$context;
	const members = await context.adapter.findMany<{ role: string; organizationId: string }>({
		model: "member",
		where: [{ field: "userId", value: result.user.id }],
		limit: 10,
	});
	expect(members).toHaveLength(1);
	expect(members[0].role).toBe("admin");
	const session = await context.adapter.findOne<{ activeOrganizationId: string }>({
		model: "session",
		where: [{ field: "userId", value: result.user.id }],
	});
	expect(session?.activeOrganizationId).toBe(members[0].organizationId);
});

it("a wrong password is rejected", async () => {
	const auth = createAuth(authEnv);
	const email = `wrong-password-${crypto.randomUUID()}@example.com`;
	const password = "correct-password-123";
	await auth.api.signUpEmail({ body: { name: "Test User", email, password } });

	await expect(
		auth.api.signInEmail({ body: { email, password: "definitely-wrong" } }),
	).rejects.toThrow();
});
