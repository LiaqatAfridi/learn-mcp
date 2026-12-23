-- Per-company settings. Like every business table, this is forced under the
-- same tenant policy: a query outside forTenant sees and writes no rows.
create table if not exists company_settings (
  org_id text primary key,
  currency text not null default 'USD',
  fiscal_year_start integer not null default 1 check (fiscal_year_start between 1 and 12),
  sales_threshold numeric(14,2) not null default 0,
  updated_at timestamptz not null default now()
);

alter table company_settings enable row level security;
alter table company_settings force row level security;
create policy tenant_isolation on company_settings for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on company_settings to learn_mcp_connector;
revoke truncate on company_settings from public, learn_mcp_connector;
