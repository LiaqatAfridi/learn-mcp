https://learn-mcp-step-07.liaqat-mcp.workers.dev/mcp

# Step 07 — multi-tenant MCP server

I built the Stockroom sales server so one deployed Worker serves several companies without letting one see another's data. It has a tenant module that reads `{ orgId, userId, role, tier }` from the verified token, a tenant router, company tools, tenant-scoped helpers for KV keys, Durable Object names and background envelopes, and a cross-tenant test suite. The two seeded companies are `Stockroom Shared Co` (`gtVQ4WJANe5PoDWEcXRJ9eGSTfSvXCf7`, order `SO-A-SO-1001`) on the shared tier and `Stockroom Enterprise Co` (`I2oSh0C995rNYwXEZePwthomGCrEQrsB`, order `SO-B-SO-1001`) on the dedicated tier. `member.a@step07-test.local` belongs to both.

## Main choices

- **Shared database with row-level security for most companies, a dedicated Neon database for enterprise.** Every business row carries `org_id`, and forced RLS policies compare it with `app.tenant_id`, set for one transaction at a time through `forTenant`. Hyperdrive query caching is off on both configs, because a cache that ignores the tenant setting could hand one company another's rows.
- **A fail-closed router.** One place turns the verified tier into a Hyperdrive connection. An unknown tier or a missing binding throws; it never falls back to shared. A company with no row in the D1 `tenants` table is never treated as shared: the connection succeeds and `list_my_companies` shows it as unavailable, while data tools refuse it with a clear error.
- **No cached roles or membership.** Membership, role and tier are re-read from the auth database on every request, so removal or demotion takes effect on the next call. The handler cache key includes role and tier. Workers KV caches only company settings under `org:<orgId>:settings`, and that key is cleared on update.

## How to run, test and deploy

From `step-07-multi-tenancy/`:

- `npm install`, then `npm run dev` to run the Worker locally, and check the local `/mcp` endpoint with MCP Inspector.
- `npm run typecheck` and `npm test` (Vitest in the Workers runtime, using the NOBYPASSRLS connector URLs for both test databases). `npm test` currently passes 10 files, 59 tests. `test/tenancy/` tries guessed order IDs, cross-company cache keys, a company-id tool argument, removal, demotion and invite/accept/remove.
- `npm run db:migrate -- --target step-07 --confirm-step-07` and the matching `db:seed` command apply migrations and seed data; the same commands with `step-07-enterprise` target the dedicated database. `npm run db:show` shows which company's orders are in which database.
- `npx cf deploy` deploys only this Worker. The very first deploy used `--secrets-file` with a file outside the repo, deleted afterwards; later deploys leave `BETTER_AUTH_SECRET` untouched. Never rotate that secret without clearing the stored JWKS, otherwise the old signing key can no longer be decrypted.

## The JWKS / BETTER_AUTH_SECRET problem and fix

Claude could not finish connecting: the token endpoint returned 500 with `BetterAuthError: Failed to decrypt private key`. A redeploy had rotated `BETTER_AUTH_SECRET`, while the JWKS private key stored in remote D1 was still encrypted with the old secret. I found the exact failing step by reading the live request logs, deleted the stale `jwks` rows so Better Auth generated fresh keys under the current secret, and redeployed without changing the secret again. `/api/auth/jwks` returns 200 with the new key, and the regression test covers clearing and regenerating JWKS.

## Client testing and screenshots

I tested the deployed server in Claude and ChatGPT. Screenshots saved in this step's folder:

- `claude.png`, `claude-1.png`, `claude-2.png`, `claude-3.png`
- `chatgpt.png`, `chatgpt-1.png`, `chatgpt-2.png`, `chatgpt-3.png`

## NOT TESTED

- Company closure: the ordered procedure is written in `TENANCY.md`, but no close tool exists and it is NOT TESTED.
- Tailing and reading the Worker logs during a normal run: NOT TESTED.
- Per-company OIDC SSO: NOT TESTED.

## Reflection
- What I learned: A company's data is kept apart by the server, not by the user's input: the company comes from the verified token, the router picks the shared database with row-level security or a dedicated database, and an unknown company is refused instead of falling back to shared.
- What was hard and how I got past it: Claude failed to finish connecting because a redeploy rotated BETTER_AUTH_SECRET, so the token endpoint could not decrypt the stored signing key. I found it by reading the live request logs, deleted the old key rows, and redeployed without changing the secret.
- What I will learn next on my own: How to test closing a company across every store, and how to tail and read the Worker logs during a normal run.
