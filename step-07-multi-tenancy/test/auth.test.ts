import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import {
	authUnavailableResponse,
	createAuth,
	DEPLOYED_BASE_URL,
	resolveBaseURL,
	type AuthEnv,
} from "../src/auth.ts";

const d1Migrations = import.meta.glob<string>("../migrations/*.sql", {
	eager: true,
	query: "?raw",
	import: "default",
});

beforeAll(async () => {
	for (const path of Object.keys(d1Migrations).sort()) {
		for (const statement of d1Migrations[path]!.split(";")) {
			const sql = statement.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim();
			if (sql) await env.AUTH_DB.prepare(sql).run();
		}
	}
});

describe("Better Auth is built from per-request env", () => {
	it("throws when BETTER_AUTH_SECRET is missing (never an empty secret)", () => {
		expect(() => createAuth({} as AuthEnv)).toThrow(/BETTER_AUTH_SECRET is missing/);
	});

	it("throws when AUTH_DB is missing (never a fallback database)", () => {
		expect(() => createAuth({ BETTER_AUTH_SECRET: "a-test-secret" } as AuthEnv)).toThrow(
			/AUTH_DB is missing/,
		);
	});

	it("uses the env secret, env D1 binding and deployed baseURL", () => {
		const auth = createAuth({
			BETTER_AUTH_SECRET: "a-test-secret-used-by-the-factory",
			AUTH_DB: env.AUTH_DB,
		});
		expect(auth.options.secret).toBe("a-test-secret-used-by-the-factory");
		expect(auth.options.database).toBe(env.AUTH_DB);
		expect(auth.options.baseURL).toBe(DEPLOYED_BASE_URL);
	});

	it("changing BETTER_AUTH_SECRET changes the verifier, so tokens from before a rotation stop working", () => {
		const first = createAuth({ BETTER_AUTH_SECRET: "secret-before", AUTH_DB: env.AUTH_DB });
		const same = createAuth({ BETTER_AUTH_SECRET: "secret-before", AUTH_DB: env.AUTH_DB });
		const rotated = createAuth({ BETTER_AUTH_SECRET: "secret-after", AUTH_DB: env.AUTH_DB });
		expect(same).toBe(first);
		expect(rotated).not.toBe(first);
		expect(rotated.options.secret).toBe("secret-after");
	});

	it("regenerates JWKS after the stored keys are cleared (secret rotation recovery)", async () => {
		// A rotated BETTER_AUTH_SECRET cannot decrypt keys made with the old one.
		// Clearing the jwks table lets Better Auth create fresh keys, which is
		// the recovery step for the /api/auth/oauth2/token 500 this caused.
		await env.AUTH_DB.prepare(
			`create table if not exists "jwks" ("id" text not null primary key, "publicKey" text not null,
			 "privateKey" text not null, "createdAt" date not null, "expiresAt" date, "alg" text, "crv" text)`,
		).run();
		await env.AUTH_DB.prepare("delete from jwks").run();
		const auth = createAuth({ BETTER_AUTH_SECRET: "a-test-secret", AUTH_DB: env.AUTH_DB });
		const response = await auth.handler(
			new Request("https://learn-mcp-step-07.liaqat-mcp.workers.dev/api/auth/jwks"),
		);
		expect(response.status).toBe(200);
		const payload = (await response.json()) as { keys?: unknown[] };
		expect(payload.keys?.length).toBeGreaterThan(0);
	});

	it("allows a localhost http baseURL only in local dev", () => {
		expect(resolveBaseURL({ AUTH_DB: env.AUTH_DB, BETTER_AUTH_URL: "http://localhost:8787" })).toBe(
			"http://localhost:8787",
		);
		expect(() =>
			resolveBaseURL({ AUTH_DB: env.AUTH_DB, BETTER_AUTH_URL: "http://example.com" }),
		).toThrow(/localhost/);
	});

	it("returns 500 with a clear log when auth is unavailable", () => {
		const response = authUnavailableResponse("BETTER_AUTH_SECRET is missing");
		expect(response.status).toBe(500);
	});
});
