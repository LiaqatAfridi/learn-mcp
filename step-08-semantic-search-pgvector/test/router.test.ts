import { expect, it } from "vite-plus/test";
import { connectionForTier } from "../src/db.ts";

const env = {
	HYPERDRIVE: { connectionString: "postgresql://shared.example/db" },
	ENTERPRISE_HYPERDRIVE: { connectionString: "postgresql://enterprise.example/db" },
};

it("shared and enterprise resolve to different connections", () => {
	expect(connectionForTier(env, "shared")).toBe("postgresql://shared.example/db");
	expect(connectionForTier(env, "enterprise")).toBe("postgresql://enterprise.example/db");
});

it("an unknown tier never falls back to shared", () => {
	expect(() => connectionForTier(env, "other")).toThrow(/Unknown tenant tier/);
	expect(() => connectionForTier(env, undefined)).toThrow(/Unknown tenant tier/);
});

it("a missing binding fails closed instead of borrowing the other one", () => {
	expect(() => connectionForTier({ HYPERDRIVE: env.HYPERDRIVE }, "enterprise")).toThrow(
		/Missing ENTERPRISE_HYPERDRIVE binding/,
	);
	expect(() => connectionForTier({ ENTERPRISE_HYPERDRIVE: env.ENTERPRISE_HYPERDRIVE }, "shared")).toThrow(
		/Missing HYPERDRIVE binding/,
	);
});
