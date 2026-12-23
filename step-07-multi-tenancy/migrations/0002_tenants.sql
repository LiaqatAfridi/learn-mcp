-- One row per company: the verified token's orgId is looked up here on every
-- request to decide the isolation tier. A company with no row fails closed.
create table if not exists tenants (
  org_id text primary key,
  tier text not null check (tier in ('shared', 'enterprise')),
  database_binding text not null default 'HYPERDRIVE'
);
