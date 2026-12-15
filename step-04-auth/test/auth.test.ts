import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import {
	authUnavailableResponse,
	createAuth,
	DEPLOYED_BASE_URL,
	resolveBaseURL,
	type AuthEnv,
} from "../src/auth.ts";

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
