https://learn-mcp-step-06.liaqat-mcp.workers.dev/mcp

# Step 06: Production Data Tools on Neon

## What this build covers

The step 5 sales server, made production-ready: Hyperdrive-backed connections through the least-privilege `learn_mcp_connector` role, `list_orders` (filters and cursor pagination), `get_sales_summary` (by month, product or customer), `get_order`, `create_order` (one transaction, catalogue price copied into `unit_price`), and forced row-level security on every business table. All Neon tools go through one `forTenant(ctx, fn)` helper that sets `app.tenant_id` with `set_config(..., true)` inside a transaction.

Deployed to the live `/mcp` URL above and signed in on the deployed server. The step-06 branch was migrated and seeded for the organization read from the remote auth database.

## Local test user

Sign-up went through Better Auth's `/api/auth/sign-up/email` against the local Worker and local D1; the session hook created the personal organization. The company id was read from the local D1 `member` table and used to seed the dev branch. Credentials are local only and are not written here.

## Which check catches which bug

| Planted bug | What happens | Check that catches it |
| --- | --- | --- |
| A policy with `WITH CHECK (true)` on `sales.customers` | As company A, an insert of a row for company B succeeds instead of being refused | The data matrix's cross-company write probe in `test/data-matrix.test.ts`. It failed with `expected true to be false`, then the policy was restored. |
| A query run outside `forTenant` (simulated with `testTenantBypass`) | No tenant is set, so forced RLS fails closed and the company's own orders disappear | The data matrix: its "own orders exist" assertion fails. The test plants the bug, proves the failure, removes it and re-runs the matrix. |
| A business query with no `org_id` in its `WHERE` clause | Row-level security still hides the other company, so the data matrix passes | `checkQueries()` in `test/data-matrix.test.ts`, which reads `businessQueries()` and requires `org_id = $1` in every SELECT (and `org_id` plus `$1` in every INSERT). The matrix cannot catch this one. |

The other pass/fail checks are `test/connector-role.test.ts` (`rolbypassrls` false), the forced-RLS and `USING`/`WITH CHECK` policy assertions, the `SECURITY DEFINER`/view/`TRUNCATE` assertions, and the `create_order` rollback test. Errors and logs redact connection strings and never include rows.

## Verification

`npm run typecheck` passed. `npm test` passed 39 tests in 7 files after all three bugs were removed.

## Screenshots

![Claude: step 6 tools](claude.png)
Claude: step 6 tools

![Claude: step 6 tools](claude-2.png)
Claude: step 6 tools

![ChatGPT: step 6 tools](chatgpt.png)
ChatGPT: step 6 tools

![ChatGPT: step 6 tools](chatgpt-2.png)
ChatGPT: step 6 tools

## Reflection

- What I learned: Hyperdrive pools Postgres connections for Workers, and its query caching must stay off for company data. I used an owner role for migrations and a limited connector role with no BYPASSRLS, with forced row-level security. The company is set inside each transaction with set_config(..., true), so a pooled connection never carries it over. A data matrix catches leaks that row-level security hides, but only a check of the queries themselves catches a query with no org_id filter.
- What was hard and how I got past it: Three Neon branches with separate owner and connector URLs were confusing, and the connector role could not sign in until I gave it a password with ALTER ROLE. Creating the Hyperdrive config failed twice because of wrong key names and caching settings that the API rejects. I solved it by keeping secrets in files outside the repo, letting OpenCode run the setup scripts, and reading each error carefully.
- What I will learn next on my own: How Neon branching and role permissions work in more depth, so I can test migrations safely on a branch before touching production.
