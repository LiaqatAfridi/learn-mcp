/** Identity extracted from a verified access token. No caller-supplied input
 * can set orgId, userId, role or tier — all four come from ctx.authInfo.extra,
 * which is built by re-reading the member and tenant rows from the auth
 * database on every request. */
export type Tier = "shared" | "enterprise";

export type ServerIdentity = {
	orgId?: string;
	userId?: string;
	role?: string;
	tier?: Tier;
	/** Set when the company has no usable tenancy record. The connection is
	 * still allowed so list_my_companies can offer another company; only tool
	 * calls for this company are refused. */
	tenancyError?: string;
	requestId?: string;
};
