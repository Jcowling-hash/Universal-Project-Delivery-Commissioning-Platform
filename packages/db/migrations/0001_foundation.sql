-- 0001_foundation: schema, roles, request-context helpers, shared domains.
--
-- Runtime contract: the application connects as a login role that is a member
-- of core_app and, inside every transaction, runs
--   SELECT set_config('app.tenant_id', '<uuid>', true);
--   SELECT set_config('app.principal_id', '<uuid>', true);   -- optional
-- Row-level security (0006) filters every tenant-owned table on app.tenant_id.

CREATE SCHEMA IF NOT EXISTS core;

DO $$
BEGIN
  -- Runtime role. Subject to RLS.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'core_app') THEN
    CREATE ROLE core_app NOLOGIN;
  END IF;
  -- Platform operator role (tenant onboarding, support). Bypasses RLS.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'core_platform_admin') THEN
    CREATE ROLE core_platform_admin NOLOGIN BYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA core TO core_app, core_platform_admin;

CREATE FUNCTION core.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE FUNCTION core.current_principal_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.principal_id', true), '')::uuid
$$;

-- Stable machine key used by every configuration definition.
-- Lower snake case segments, optionally dotted: "a", "a_b", "a.b_c".
CREATE DOMAIN core.config_key AS text
  CHECK (VALUE ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$' AND length(VALUE) <= 100);

CREATE FUNCTION core.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
