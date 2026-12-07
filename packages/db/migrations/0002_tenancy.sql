-- 0002_tenancy: tenant (isolation boundary), external directory links,
-- business (operating unit inside a tenant), principal (a user inside a tenant).

CREATE TABLE core.tenant (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         core.config_key NOT NULL UNIQUE,
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'suspended', 'archived')),
  settings    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.business (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  key         core.config_key NOT NULL,
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'archived')),
  settings    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, id)
);

-- Binds a platform tenant (optionally one business in it) to an external
-- identity/collaboration directory. One external directory maps to exactly
-- one platform tenant; a tenant may link several.
CREATE TABLE core.directory_link (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id         uuid,           -- NULL = serves the whole tenant
  provider            core.config_key NOT NULL,
  external_tenant_id  text NOT NULL,
  display_name        text,
  settings            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_tenant_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE core.principal (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  directory_link_id  uuid,
  external_subject   text,
  email              text,
  display_name       text NOT NULL,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, directory_link_id, external_subject),
  FOREIGN KEY (tenant_id, directory_link_id)
    REFERENCES core.directory_link (tenant_id, id) ON DELETE SET NULL (directory_link_id)
);

CREATE TRIGGER tenant_touch BEFORE UPDATE ON core.tenant
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
CREATE TRIGGER directory_link_touch BEFORE UPDATE ON core.directory_link
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
CREATE TRIGGER business_touch BEFORE UPDATE ON core.business
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
CREATE TRIGGER principal_touch BEFORE UPDATE ON core.principal
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
