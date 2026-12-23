-- 0006_connector_staging_read.sql
-- Step 5's read-only tools describe_schema and compare_designs still read the
-- original spreadsheet in staging.flat_sales. The connector needs SELECT there,
-- not write access and not DDL. staging is not a business table, so it is not
-- part of the row-level-security set; every staging query still filters by the
-- caller's org_id in the tool.
GRANT USAGE ON SCHEMA staging TO learn_mcp_connector;
REVOKE CREATE ON SCHEMA staging FROM learn_mcp_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA staging TO learn_mcp_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging
  GRANT SELECT ON TABLES TO learn_mcp_connector;
