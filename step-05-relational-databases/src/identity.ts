/** Identity extracted from a verified access token. No caller-supplied input
 * can set orgId, userId or role — they come from ctx.authInfo.extra only. */
export type ServerIdentity = {
	orgId?: string;
	userId?: string;
	role?: string;
};
