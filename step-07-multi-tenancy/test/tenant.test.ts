import { expect, it } from "vite-plus/test";
import type { ServerIdentity } from "../src/identity.ts";
import {
	isTier,
	requireTenant,
	tenantEnvelope,
	tenantKey,
	tenantObjectName,
} from "../src/tenant.ts";

const FULL: ServerIdentity = {
	orgId: "org-a",
	userId: "user-a",
	role: "admin",
	tier: "shared",
};

it("tenantKey always starts with the company and never with user input", () => {
	expect(tenantKey(FULL, "settings")).toBe("org:org-a:settings");
	expect(tenantKey(FULL, "cache", "summary")).toBe("org:org-a:cache:summary");
	expect(() => tenantKey({}, "settings")).toThrow(/No verified company/);
});

it("tenantObjectName names one object per user, or one for the company", () => {
	expect(tenantObjectName(FULL, "user", "draft")).toBe("org:org-a:user:user-a:draft");
	expect(tenantObjectName(FULL, "company", "quota")).toBe("org:org-a:quota");
	expect(() => tenantObjectName({ orgId: "org-a" }, "user", "draft")).toThrow(/No verified user/);
	expect(() => tenantObjectName({}, "company", "quota")).toThrow(/No verified company/);
});

it("a tenant envelope carries company, user and request id", () => {
	expect(tenantEnvelope(FULL, "req-1")).toEqual({
		orgId: "org-a",
		userId: "user-a",
		requestId: "req-1",
	});
	expect(() => tenantEnvelope({ orgId: "org-a" }, "req-1")).toThrow(/No verified company/);
});

it("tier validation rejects anything but shared and enterprise", () => {
	expect(isTier("shared")).toBe(true);
	expect(isTier("enterprise")).toBe(true);
	expect(isTier("other")).toBe(false);
	expect(isTier(undefined)).toBe(false);
	expect(() => requireTenant({ ...FULL, tier: "other" as ServerIdentity["tier"] })).toThrow(
		/Incomplete tenant context/,
	);
});

it("requireTenant fails closed when any of the four values is missing", () => {
	expect(requireTenant(FULL)).toEqual({ ...FULL });
	expect(() => requireTenant({ ...FULL, role: undefined })).toThrow(/Incomplete tenant context/);
	expect(() => requireTenant({ ...FULL, userId: undefined })).toThrow(/Incomplete tenant context/);
});
