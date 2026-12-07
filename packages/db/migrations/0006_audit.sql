-- 0006_audit: append-only change log for every tenant-owned table.

CREATE TABLE core.audit_event (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL,   -- no FK: the log outlives a deleted tenant until purged
  table_name   text NOT NULL,
  row_id       uuid,
  action       text NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  actor_id     uuid DEFAULT core.current_principal_id(),
  txid         bigint NOT NULL DEFAULT txid_current(),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  old_row      jsonb,
  new_row      jsonb
);
CREATE INDEX audit_event_by_row ON core.audit_event (tenant_id, table_name, row_id, occurred_at);

CREATE FUNCTION core.audit_row() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  v_row jsonb := coalesce(v_new, v_old);
BEGIN
  IF TG_OP = 'UPDATE' AND v_old = v_new THEN
    RETURN NULL;
  END IF;
  INSERT INTO core.audit_event (tenant_id, table_name, row_id, action, old_row, new_row)
  VALUES ((v_row ->> 'tenant_id')::uuid, TG_TABLE_NAME, (v_row ->> 'id')::uuid,
          lower(TG_OP), v_old, v_new);
  RETURN NULL;
END
$$;

-- Attach to every table with a tenant_id, except logs and counters.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'core' AND c.relkind = 'r'
       AND c.relname NOT IN ('audit_event', 'naming_counter', 'workflow_event')
  LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON core.%I
                    FOR EACH ROW EXECUTE FUNCTION core.audit_row()', r.relname);
  END LOOP;
END
$$;
