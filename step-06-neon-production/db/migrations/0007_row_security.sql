-- 0007_row_security.sql
-- The database becomes the second guard behind the tools. Every business table
-- is forced (so even the owner obeys policies) and one policy for all roles
-- compares org_id with the company set for this transaction by every tool via
-- set_config('app.tenant_id', $1, true). A query with no company set sees no
-- rows and can write none: current_setting(..., true) returns null, and null
-- never equals an org_id.
alter table sales.customers enable row level security;
alter table sales.customers force row level security;
create policy tenant_isolation on sales.customers for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.categories enable row level security;
alter table sales.categories force row level security;
create policy tenant_isolation on sales.categories for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.products enable row level security;
alter table sales.products force row level security;
create policy tenant_isolation on sales.products for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.orders enable row level security;
alter table sales.orders force row level security;
create policy tenant_isolation on sales.orders for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.order_items enable row level security;
alter table sales.order_items force row level security;
create policy tenant_isolation on sales.order_items for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Lesson 19.10: row-level security never applies to TRUNCATE, and a view runs
-- with its owner's rights unless it is security_invoker. No such objects are
-- created here; these revokes keep the connector from gaining a way around a
-- policy through DDL or a whole-table command.
revoke create on schema sales, staging from public, learn_mcp_connector;
revoke truncate on all tables in schema sales from public, learn_mcp_connector;
revoke truncate on all tables in schema staging from public, learn_mcp_connector;
