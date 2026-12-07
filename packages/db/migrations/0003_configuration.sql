-- 0003_configuration: everything a tenant or business configures.
--
-- Every configuration table shares this shape:
--   tenant_id          owning tenant (never NULL: no cross-tenant shared rows)
--   business_id        NULL = applies to the whole tenant, else one business
--   config_package_id  NULL = authored in-app, else the package that installed it
--   key                stable machine key, unique per (tenant, business)
-- Platform-supplied defaults are shipped as configuration packages and
-- installed per tenant, so every row is tenant-owned and RLS stays simple.

-- ---------------------------------------------------------------------------
-- Configuration packages (provenance of installed configuration)
-- ---------------------------------------------------------------------------
CREATE TABLE core.config_package (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id   uuid,
  key           core.config_key NOT NULL,
  version       text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+([-+].+)?$'),
  checksum      text,
  manifest      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(manifest) = 'object'),
  status        text NOT NULL DEFAULT 'installed'
                CHECK (status IN ('installed', 'superseded', 'removed')),
  installed_at  timestamptz NOT NULL DEFAULT now(),
  installed_by  uuid,
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Entity classes: the platform modules a type can bind to. Global and
-- platform-owned; these are software behaviours, not business categories.
-- ---------------------------------------------------------------------------
CREATE TABLE core.entity_class (
  key          core.config_key PRIMARY KEY,
  name         text NOT NULL,
  description  text
);

INSERT INTO core.entity_class (key, name, description) VALUES
  ('project',    'Project',    'Type of a project record (core.project.project_type_id).'),
  ('asset',      'Asset',      'A discrete physical or logical item that is tracked individually.'),
  ('system',     'System',     'A grouping of assets that function together.'),
  ('location',   'Location',   'A place or zone that other records sit in.'),
  ('document',   'Document',   'A controlled document with revisions and files.'),
  ('inspection', 'Inspection', 'A check, test or verification activity with a recorded outcome.'),
  ('record',     'Record',     'Any other configurable record.');

-- ---------------------------------------------------------------------------
-- Option sets (enumerations for 'option' attributes)
-- ---------------------------------------------------------------------------
CREATE TABLE core.option_set (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid,
  config_package_id  uuid,
  key                core.config_key NOT NULL,
  name               text NOT NULL,
  description        text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

CREATE TABLE core.option_item (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  option_set_id  uuid NOT NULL,
  value          text NOT NULL CHECK (length(value) BETWEEN 1 AND 200),
  label          text NOT NULL,
  ordinal        integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  UNIQUE (option_set_id, value),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, option_set_id) REFERENCES core.option_set (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Taxonomies (hierarchical classifications: disciplines, categories, ...)
-- ---------------------------------------------------------------------------
CREATE TABLE core.taxonomy (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid,
  config_package_id  uuid,
  key                core.config_key NOT NULL,
  name               text NOT NULL,
  description        text,
  -- NULL = may classify any entity class; else only the listed classes.
  entity_class_keys  core.config_key[],
  allow_multiple     boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

CREATE TABLE core.taxonomy_term (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  taxonomy_id     uuid NOT NULL,
  parent_term_id  uuid,
  code            text NOT NULL CHECK (length(code) BETWEEN 1 AND 50),
  name            text NOT NULL,
  description     text,
  ordinal         integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  metadata        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  UNIQUE (taxonomy_id, code),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, taxonomy_id, id),
  FOREIGN KEY (tenant_id, taxonomy_id) REFERENCES core.taxonomy (tenant_id, id) ON DELETE CASCADE,
  -- parent must be in the same taxonomy
  FOREIGN KEY (tenant_id, taxonomy_id, parent_term_id)
    REFERENCES core.taxonomy_term (tenant_id, taxonomy_id, id) ON DELETE CASCADE,
  CHECK (parent_term_id IS DISTINCT FROM id)
);

-- ---------------------------------------------------------------------------
-- Workflows (state machines for records and projects)
-- ---------------------------------------------------------------------------
CREATE TABLE core.workflow_definition (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid,
  config_package_id  uuid,
  key                core.config_key NOT NULL,
  name               text NOT NULL,
  description        text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

CREATE TABLE core.workflow_state (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL,
  workflow_definition_id  uuid NOT NULL,
  key                     core.config_key NOT NULL,
  name                    text NOT NULL,
  ordinal                 integer NOT NULL DEFAULT 0,
  is_initial              boolean NOT NULL DEFAULT false,
  is_terminal             boolean NOT NULL DEFAULT false,
  metadata                jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  UNIQUE (workflow_definition_id, key),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workflow_definition_id, id),
  FOREIGN KEY (tenant_id, workflow_definition_id)
    REFERENCES core.workflow_definition (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX workflow_state_one_initial
  ON core.workflow_state (workflow_definition_id) WHERE is_initial;

CREATE TABLE core.workflow_transition (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL,
  workflow_definition_id  uuid NOT NULL,
  key                     core.config_key NOT NULL,
  name                    text NOT NULL,
  from_state_id           uuid,          -- NULL = from any non-terminal state
  to_state_id             uuid NOT NULL,
  required_permission     core.config_key,
  guard                   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(guard) = 'object'),
  UNIQUE (workflow_definition_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_definition_id)
    REFERENCES core.workflow_definition (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_definition_id, from_state_id)
    REFERENCES core.workflow_state (tenant_id, workflow_definition_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_definition_id, to_state_id)
    REFERENCES core.workflow_state (tenant_id, workflow_definition_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Naming schemes (identifier patterns) and their counters
-- ---------------------------------------------------------------------------
CREATE TABLE core.naming_scheme (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid,
  config_package_id  uuid,
  key                core.config_key NOT NULL,
  name               text NOT NULL,
  -- Token pattern interpreted by the naming engine, e.g. "{project.code}-{type.code}-{seq:4}".
  pattern            text NOT NULL,
  -- Which tokens partition the sequence counter, e.g. {"project.code","type.code"}.
  sequence_scope     text[] NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

CREATE TABLE core.naming_counter (
  tenant_id         uuid NOT NULL,
  naming_scheme_id  uuid NOT NULL,
  scope_value       text NOT NULL DEFAULT '',   -- resolved values of sequence_scope tokens, joined
  last_value        bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  PRIMARY KEY (naming_scheme_id, scope_value),
  FOREIGN KEY (tenant_id, naming_scheme_id) REFERENCES core.naming_scheme (tenant_id, id) ON DELETE CASCADE
);

-- Atomically allocates the next sequence number for a scheme and scope.
CREATE FUNCTION core.next_sequence_value(p_naming_scheme_id uuid, p_scope_value text DEFAULT '')
RETURNS bigint LANGUAGE sql VOLATILE AS $$
  INSERT INTO core.naming_counter AS c (tenant_id, naming_scheme_id, scope_value, last_value)
  SELECT s.tenant_id, s.id, coalesce(p_scope_value, ''), 1
    FROM core.naming_scheme s WHERE s.id = p_naming_scheme_id
  ON CONFLICT (naming_scheme_id, scope_value)
    DO UPDATE SET last_value = c.last_value + 1
  RETURNING last_value
$$;

-- ---------------------------------------------------------------------------
-- Roles (permission bundles granted through memberships)
-- ---------------------------------------------------------------------------
CREATE TABLE core.role (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid,
  config_package_id  uuid,
  key                core.config_key NOT NULL,
  name               text NOT NULL,
  permissions        core.config_key[] NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

-- ---------------------------------------------------------------------------
-- Entity types and their attribute definitions
-- ---------------------------------------------------------------------------
CREATE TABLE core.entity_type (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id             uuid,
  config_package_id       uuid,
  entity_class_key        core.config_key NOT NULL REFERENCES core.entity_class (key),
  key                     core.config_key NOT NULL,
  code                    text,          -- short code usable by naming patterns
  name                    text NOT NULL,
  description             text,
  parent_type_id          uuid,          -- single inheritance, same class
  is_abstract             boolean NOT NULL DEFAULT false,
  workflow_definition_id  uuid,
  naming_scheme_id        uuid,
  display                 jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(display) = 'object'),
  is_active               boolean NOT NULL DEFAULT true,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id),
  FOREIGN KEY (tenant_id, parent_type_id) REFERENCES core.entity_type (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_definition_id) REFERENCES core.workflow_definition (tenant_id, id),
  FOREIGN KEY (tenant_id, naming_scheme_id) REFERENCES core.naming_scheme (tenant_id, id),
  CHECK (parent_type_id IS DISTINCT FROM id)
);

CREATE TABLE core.attribute_definition (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  uuid NOT NULL,
  entity_type_id             uuid NOT NULL,
  key                        core.config_key NOT NULL,
  label                      text NOT NULL,
  description                text,
  data_type                  text NOT NULL CHECK (data_type IN (
                               'text', 'integer', 'decimal', 'boolean', 'date', 'datetime',
                               'option', 'reference', 'quantity', 'json')),
  is_required                boolean NOT NULL DEFAULT false,
  is_multi                   boolean NOT NULL DEFAULT false,
  unit                       text,      -- default unit for 'quantity'
  option_set_id              uuid,      -- required for 'option'
  reference_entity_type_id   uuid,      -- required for 'reference'
  default_value              jsonb,
  -- Keys understood by core.validate_attributes: min, max, min_length, max_length, pattern, units.
  validation                 jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(validation) = 'object'),
  group_label                text,
  ordinal                    integer NOT NULL DEFAULT 0,
  is_active                  boolean NOT NULL DEFAULT true,
  UNIQUE (entity_type_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entity_type_id) REFERENCES core.entity_type (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, option_set_id) REFERENCES core.option_set (tenant_id, id),
  FOREIGN KEY (tenant_id, reference_entity_type_id) REFERENCES core.entity_type (tenant_id, id),
  CHECK ((data_type = 'option') = (option_set_id IS NOT NULL)),
  CHECK ((data_type = 'reference') = (reference_entity_type_id IS NOT NULL))
);

-- ---------------------------------------------------------------------------
-- Relationship types and the type pairs they may connect
-- ---------------------------------------------------------------------------
CREATE TABLE core.relationship_type (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id         uuid,
  config_package_id   uuid,
  key                 core.config_key NOT NULL,
  name                text NOT NULL,          -- forward reading, source -> target
  inverse_name        text NOT NULL,          -- reverse reading, target -> source
  -- 'one' = a source may have at most one target of this type (and vice versa).
  max_targets         text NOT NULL DEFAULT 'many' CHECK (max_targets IN ('one', 'many')),
  max_sources         text NOT NULL DEFAULT 'many' CHECK (max_sources IN ('one', 'many')),
  is_acyclic          boolean NOT NULL DEFAULT false,  -- true for containment/hierarchy
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

-- If a relationship type has no rules, any pair of entity types is allowed.
-- Rules match subtypes: a rule on a parent type covers its descendants.
CREATE TABLE core.relationship_rule (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL,
  relationship_type_id   uuid NOT NULL,
  source_entity_type_id  uuid NOT NULL,
  target_entity_type_id  uuid NOT NULL,
  UNIQUE (relationship_type_id, source_entity_type_id, target_entity_type_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, relationship_type_id) REFERENCES core.relationship_type (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, source_entity_type_id) REFERENCES core.entity_type (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, target_entity_type_id) REFERENCES core.entity_type (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Templates: versioned content owned by engines (project structures,
-- registers, reports, site layouts). The core does not interpret content.
-- ---------------------------------------------------------------------------
CREATE TABLE core.template (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid,
  config_package_id  uuid,
  kind               core.config_key NOT NULL,
  key                core.config_key NOT NULL,
  version            integer NOT NULL DEFAULT 1 CHECK (version > 0),
  name               text NOT NULL,
  description        text,
  content            jsonb NOT NULL DEFAULT '{}',
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, business_id, kind, key, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id) ON DELETE SET NULL (config_package_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['option_set', 'taxonomy', 'workflow_definition', 'naming_scheme',
                           'role', 'entity_type', 'relationship_type', 'template']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON core.%I
                    FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at()', t || '_touch', t);
  END LOOP;
END
$$;
