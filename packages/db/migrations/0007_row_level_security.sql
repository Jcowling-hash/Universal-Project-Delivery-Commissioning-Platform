-- 0007_row_level_security: tenant isolation and privileges.
--
-- Every table with a tenant_id gets one policy: rows are visible and writable
-- only when tenant_id = app.tenant_id. With no tenant set, nothing is visible.
-- RLS is FORCEd so the table owner is filtered too; only core_platform_admin
-- (BYPASSRLS) and superusers see across tenants.
--
-- Cross-tenant references are blocked independently of RLS: every foreign key
-- between tenant-owned tables includes tenant_id (see 0003, 0004).

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'core' AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE core.%I ENABLE ROW LEVEL SECURITY', r.relname);
    -- directory_link stays unforced so core.resolve_directory_tenant (owner) can read it.
    IF r.relname <> 'directory_link' THEN
      EXECUTE format('ALTER TABLE core.%I FORCE ROW LEVEL SECURITY', r.relname);
    END IF;
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON core.%I
         USING (tenant_id = core.current_tenant_id())
         WITH CHECK (tenant_id = core.current_tenant_id())', r.relname);
  END LOOP;
END
$$;

-- The tenant row itself: a session sees only its own tenant.
ALTER TABLE core.tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON core.tenant
  USING (id = core.current_tenant_id())
  WITH CHECK (id = core.current_tenant_id());

-- Sign-in bootstrap: map an external directory to a platform tenant before
-- any tenant context exists. Returns NULL for unknown or inactive links.
CREATE FUNCTION core.resolve_directory_tenant(p_provider text, p_external_tenant_id text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.tenant_id
    FROM core.directory_link l
    JOIN core.tenant t ON t.id = l.tenant_id
   WHERE l.provider = p_provider
     AND l.external_tenant_id = p_external_tenant_id
     AND l.is_active
     AND t.status = 'active'
$$;
REVOKE ALL ON FUNCTION core.resolve_directory_tenant(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_directory_tenant(text, text) TO core_app;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core TO core_app;
REVOKE INSERT, UPDATE, DELETE ON core.tenant, core.directory_link, core.entity_class FROM core_app;
REVOKE UPDATE, DELETE ON core.audit_event FROM core_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA core TO core_app;

GRANT ALL ON ALL TABLES IN SCHEMA core TO core_platform_admin;
GRANT ALL ON ALL SEQUENCES IN SCHEMA core TO core_platform_admin;
GRANT EXECUTE ON FUNCTION core.resolve_directory_tenant(text, text) TO core_platform_admin;
REVOKE INSERT, UPDATE, DELETE ON core.entity_class FROM core_platform_admin;
REVOKE UPDATE, DELETE ON core.audit_event FROM core_platform_admin;
