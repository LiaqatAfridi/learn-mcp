-- 0005_connector_role.sql
-- The Worker signs in as a role created in SQL, not in the Neon console or API:
-- those roles join neon_superuser and inherit BYPASSRLS, which skips every row
-- security policy. A SQL-created role starts with no such membership, and we
-- spell out NOBYPASSRLS so a reader can see the guarantee in the migration.
-- Idempotent: rerunning this file against an already-migrated branch is safe.
DO $role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'learn_mcp_connector'
  ) THEN
    CREATE ROLE learn_mcp_connector
      NOLOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      NOREPLICATION;
  END IF;
END
$role$;

-- Connect, use the business schema, and read/write business rows only.
-- No CREATE on the schema means no schema changes; TRUNCATE is never granted,
-- because row-level security does not apply to it.
DO $connect$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO learn_mcp_connector', current_database());
END
$connect$;

GRANT USAGE ON SCHEMA sales TO learn_mcp_connector;
REVOKE CREATE ON SCHEMA sales FROM learn_mcp_connector;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sales TO learn_mcp_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM learn_mcp_connector;

-- Future business tables get the same row-level grants automatically.
ALTER DEFAULT PRIVILEGES IN SCHEMA sales
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO learn_mcp_connector;
