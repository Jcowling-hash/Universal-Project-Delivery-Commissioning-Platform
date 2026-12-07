-- 0004_records: runtime data. Projects, entities (assets, systems, documents,
-- inspections and any other configured class), relationship edges,
-- classifications, files, workflow history, memberships, external resources.

CREATE TABLE core.project (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid NOT NULL,
  project_type_id    uuid NOT NULL,          -- entity_type with entity_class_key = 'project'
  code               text NOT NULL CHECK (length(code) BETWEEN 1 AND 100),
  name               text NOT NULL,
  description        text,
  workflow_state_id  uuid,
  attributes         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  archived_at        timestamptz,
  UNIQUE (tenant_id, business_id, code),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, business_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id),
  FOREIGN KEY (tenant_id, project_type_id) REFERENCES core.entity_type (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_state_id) REFERENCES core.workflow_state (tenant_id, id)
);
CREATE INDEX project_attributes_gin ON core.project USING gin (attributes jsonb_path_ops);

-- Configuration package versions a project was created with (pinned), so a
-- later package upgrade does not change an existing project's rules.
CREATE TABLE core.project_config_pin (
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  project_id         uuid NOT NULL,
  config_package_id  uuid NOT NULL,
  pinned_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, config_package_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES core.project (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, config_package_id) REFERENCES core.config_package (tenant_id, id)
);

CREATE TABLE core.entity (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  business_id        uuid NOT NULL,
  project_id         uuid,                   -- NULL = business-level record
  entity_type_id     uuid NOT NULL,
  entity_class_key   core.config_key NOT NULL REFERENCES core.entity_class (key),  -- copied from type by trigger
  code               text CHECK (length(code) BETWEEN 1 AND 200),
  name               text NOT NULL,
  description        text,
  workflow_state_id  uuid,
  attributes         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  archived_at        timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id),
  -- project must belong to the same business
  FOREIGN KEY (tenant_id, business_id, project_id)
    REFERENCES core.project (tenant_id, business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, entity_type_id) REFERENCES core.entity_type (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_state_id) REFERENCES core.workflow_state (tenant_id, id)
);
-- Codes are unique per class within a project, or within a business when not project-scoped.
CREATE UNIQUE INDEX entity_code_in_project
  ON core.entity (tenant_id, project_id, entity_class_key, code)
  WHERE project_id IS NOT NULL AND code IS NOT NULL;
CREATE UNIQUE INDEX entity_code_in_business
  ON core.entity (tenant_id, business_id, entity_class_key, code)
  WHERE project_id IS NULL AND code IS NOT NULL;
CREATE INDEX entity_by_project_type ON core.entity (tenant_id, project_id, entity_type_id);
CREATE INDEX entity_by_project_class ON core.entity (tenant_id, project_id, entity_class_key);
CREATE INDEX entity_attributes_gin ON core.entity USING gin (attributes jsonb_path_ops);

CREATE TABLE core.relationship (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  relationship_type_id  uuid NOT NULL,
  source_entity_id      uuid NOT NULL,
  target_entity_id      uuid NOT NULL,
  ordinal               integer,
  attributes            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  UNIQUE (relationship_type_id, source_entity_id, target_entity_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, relationship_type_id) REFERENCES core.relationship_type (tenant_id, id),
  FOREIGN KEY (tenant_id, source_entity_id) REFERENCES core.entity (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, target_entity_id) REFERENCES core.entity (tenant_id, id) ON DELETE CASCADE,
  CHECK (source_entity_id <> target_entity_id)
);
CREATE INDEX relationship_by_target ON core.relationship (target_entity_id, relationship_type_id);
CREATE INDEX relationship_by_source ON core.relationship (source_entity_id, relationship_type_id);

CREATE TABLE core.entity_classification (
  tenant_id         uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  entity_id         uuid NOT NULL,
  taxonomy_id       uuid NOT NULL,
  taxonomy_term_id  uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, taxonomy_term_id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES core.entity (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, taxonomy_id, taxonomy_term_id)
    REFERENCES core.taxonomy_term (tenant_id, taxonomy_id, id) ON DELETE CASCADE
);
CREATE INDEX entity_classification_by_term ON core.entity_classification (taxonomy_term_id);

-- Binary content lives in an external store; this row points at it.
CREATE TABLE core.file_object (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  storage_provider  core.config_key NOT NULL,
  external_ref      text NOT NULL,
  file_name         text NOT NULL,
  media_type        text,
  size_bytes        bigint CHECK (size_bytes >= 0),
  checksum          text,
  metadata          jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (tenant_id, storage_provider, external_ref),
  UNIQUE (tenant_id, id)
);

CREATE TABLE core.entity_file (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  entity_id       uuid NOT NULL,
  file_object_id  uuid NOT NULL,
  role            core.config_key NOT NULL DEFAULT 'attachment',
  revision        text,
  is_current      boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  UNIQUE (entity_id, file_object_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES core.entity (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_object_id) REFERENCES core.file_object (tenant_id, id)
);
CREATE UNIQUE INDEX entity_file_one_current_per_role
  ON core.entity_file (entity_id, role) WHERE is_current AND role <> 'attachment';

CREATE TABLE core.workflow_event (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  project_id              uuid,
  entity_id               uuid,
  workflow_transition_id  uuid,
  from_state_id           uuid,
  to_state_id             uuid NOT NULL,
  comment                 text,
  data                    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(data) = 'object'),
  actor_id                uuid,
  occurred_at             timestamptz NOT NULL DEFAULT now(),
  CHECK ((project_id IS NULL) <> (entity_id IS NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES core.project (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, entity_id) REFERENCES core.entity (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_transition_id) REFERENCES core.workflow_transition (tenant_id, id),
  FOREIGN KEY (tenant_id, from_state_id) REFERENCES core.workflow_state (tenant_id, id),
  FOREIGN KEY (tenant_id, to_state_id) REFERENCES core.workflow_state (tenant_id, id)
);
CREATE INDEX workflow_event_by_entity ON core.workflow_event (entity_id, occurred_at);
CREATE INDEX workflow_event_by_project ON core.workflow_event (project_id, occurred_at);

-- Grants a role to a principal at tenant, business or project scope.
CREATE TABLE core.membership (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  principal_id  uuid NOT NULL,
  role_id       uuid NOT NULL,
  business_id   uuid,
  project_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (principal_id, role_id, business_id, project_id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES core.principal (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES core.role (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, business_id, project_id)
    REFERENCES core.project (tenant_id, business_id, id) ON DELETE CASCADE,
  CHECK (project_id IS NULL OR business_id IS NOT NULL)
);

-- Resources provisioned in external systems (sites, libraries, folders,
-- groups) for a business, project or entity.
CREATE TABLE core.external_resource (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES core.tenant (id) ON DELETE CASCADE,
  directory_link_id  uuid,
  business_id        uuid,
  project_id         uuid,
  entity_id          uuid,
  provider           core.config_key NOT NULL,
  resource_kind      core.config_key NOT NULL,
  external_id        text,
  url                text,
  template_id        uuid,
  status             text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'provisioning', 'ready', 'failed', 'retired')),
  status_detail      text,
  metadata           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, provider, resource_kind, external_id),
  FOREIGN KEY (tenant_id, directory_link_id) REFERENCES core.directory_link (tenant_id, id),
  FOREIGN KEY (tenant_id, business_id) REFERENCES core.business (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES core.project (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, entity_id) REFERENCES core.entity (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, template_id) REFERENCES core.template (tenant_id, id)
);

CREATE TRIGGER project_touch BEFORE UPDATE ON core.project
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
CREATE TRIGGER entity_touch BEFORE UPDATE ON core.entity
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
CREATE TRIGGER external_resource_touch BEFORE UPDATE ON core.external_resource
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
