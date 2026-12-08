-- Synthetic data only. Two tenants (A, B) with deliberately neutral demo
-- configuration, then assertions run as core_app under RLS.
\set ON_ERROR_STOP 1

CREATE SCHEMA test;
GRANT USAGE ON SCHEMA test TO core_app;

CREATE FUNCTION test.expect_error(p_sql text, p_like text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE p_like THEN
      RAISE EXCEPTION 'expected error like "%", got "%" from: %', p_like, SQLERRM, p_sql;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'expected error like "%", but it succeeded: %', p_like, p_sql;
END
$$;

CREATE FUNCTION test.assert(p_ok boolean, p_message text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'assertion failed: %', p_message; END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Seed (as superuser: bypasses RLS, triggers still run)
-- ---------------------------------------------------------------------------
-- ids: aa.. = tenant A, bb.. = tenant B
INSERT INTO core.tenant (id, key, name) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'tenant_a', 'Tenant A'),
  ('bb000000-0000-0000-0000-000000000000', 'tenant_b', 'Tenant B');

INSERT INTO core.directory_link (tenant_id, provider, external_tenant_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'demo_directory', 'ext-a');

INSERT INTO core.business (id, tenant_id, key, name) VALUES
  ('aa000000-0000-0000-0000-0000000000b1', 'aa000000-0000-0000-0000-000000000000', 'unit_one', 'Unit One'),
  ('bb000000-0000-0000-0000-0000000000b1', 'bb000000-0000-0000-0000-000000000000', 'unit_one', 'Unit One');

INSERT INTO core.config_package (id, tenant_id, key, version) VALUES
  ('aa000000-0000-0000-0000-0000000000c1', 'aa000000-0000-0000-0000-000000000000', 'demo_pack', '1.0.0');

-- Tenant A configuration
INSERT INTO core.workflow_definition (id, tenant_id, key, name) VALUES
  ('aa000000-0000-0000-0000-0000000000f1', 'aa000000-0000-0000-0000-000000000000', 'simple_lifecycle', 'Simple lifecycle'),
  ('aa000000-0000-0000-0000-0000000000f2', 'aa000000-0000-0000-0000-000000000000', 'other_lifecycle', 'Other lifecycle');
INSERT INTO core.workflow_state (id, tenant_id, workflow_definition_id, key, name, ordinal, is_initial, is_terminal) VALUES
  ('aa000000-0000-0000-0000-0000000000a1', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000f1', 'open', 'Open', 1, true, false),
  ('aa000000-0000-0000-0000-0000000000a2', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000f1', 'closed', 'Closed', 2, false, true),
  ('aa000000-0000-0000-0000-0000000000a3', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000f2', 'start', 'Start', 1, true, false);
INSERT INTO core.workflow_transition (tenant_id, workflow_definition_id, key, name, from_state_id, to_state_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000f1', 'close', 'Close',
   'aa000000-0000-0000-0000-0000000000a1', 'aa000000-0000-0000-0000-0000000000a2');

INSERT INTO core.option_set (id, tenant_id, config_package_id, key, name) VALUES
  ('aa000000-0000-0000-0000-0000000000e1', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'size', 'Size');
INSERT INTO core.option_item (tenant_id, option_set_id, value, label, ordinal) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000e1', 'small', 'Small', 1),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000e1', 'large', 'Large', 2);

INSERT INTO core.naming_scheme (id, tenant_id, key, name, pattern, sequence_scope) VALUES
  ('aa000000-0000-0000-0000-0000000000d1', 'aa000000-0000-0000-0000-000000000000', 'demo_tag', 'Demo tag',
   '{project.code}-{type.code}-{seq:4}', '{project.code,type.code}');

INSERT INTO core.entity_type (id, tenant_id, config_package_id, entity_class_key, key, code, name, parent_type_id, is_abstract, workflow_definition_id, naming_scheme_id) VALUES
  ('aa000000-0000-0000-0000-000000000011', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'project',  'demo_project',   'DP', 'Demo project', NULL, false, 'aa000000-0000-0000-0000-0000000000f1', NULL),
  ('aa000000-0000-0000-0000-000000000012', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'asset',    'demo_item',      'DI', 'Demo item', NULL, true, 'aa000000-0000-0000-0000-0000000000f1', 'aa000000-0000-0000-0000-0000000000d1'),
  ('aa000000-0000-0000-0000-000000000013', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'asset',    'demo_item_sized','DS', 'Demo sized item', 'aa000000-0000-0000-0000-000000000012', false, 'aa000000-0000-0000-0000-0000000000f1', 'aa000000-0000-0000-0000-0000000000d1'),
  ('aa000000-0000-0000-0000-000000000014', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'system',   'demo_group',     'DG', 'Demo group', NULL, false, NULL, NULL),
  ('aa000000-0000-0000-0000-000000000015', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'document', 'demo_document',  'DD', 'Demo document', NULL, false, NULL, NULL),
  ('aa000000-0000-0000-0000-000000000016', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000c1', 'inspection','demo_check',    'DC', 'Demo check', NULL, false, NULL, NULL);

INSERT INTO core.attribute_definition (tenant_id, entity_type_id, key, label, data_type, is_required, is_multi, option_set_id, reference_entity_type_id, validation) VALUES
  -- project
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000011', 'start_date', 'Start date', 'date', true, false, NULL, NULL, '{}'),
  -- inherited by demo_item_sized
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000012', 'serial', 'Serial', 'text', true, false, NULL, NULL, '{"pattern": "^[A-Z0-9-]+$", "max_length": 20}'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000012', 'count', 'Count', 'integer', false, false, NULL, NULL, '{"min": 0, "max": 100}'),
  -- own
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000013', 'size', 'Size', 'option', false, false, 'aa000000-0000-0000-0000-0000000000e1', NULL, '{}'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000013', 'rating', 'Rating', 'quantity', false, false, NULL, NULL, '{"min": 0, "units": ["u", "v"]}'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000013', 'tags', 'Tags', 'text', false, true, NULL, NULL, '{}'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000016', 'subject', 'Subject', 'reference', true, false, NULL, 'aa000000-0000-0000-0000-000000000012', '{}'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000016', 'passed', 'Passed', 'boolean', false, false, NULL, NULL, '{}'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000016', 'performed_at', 'Performed at', 'datetime', false, false, NULL, NULL, '{}');

INSERT INTO core.relationship_type (id, tenant_id, key, name, inverse_name, max_targets, max_sources, is_acyclic) VALUES
  ('aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000000', 'contains', 'contains', 'is contained in', 'many', 'one', true),
  ('aa000000-0000-0000-0000-000000000022', 'aa000000-0000-0000-0000-000000000000', 'documented_by', 'is documented by', 'documents', 'many', 'many', false);
INSERT INTO core.relationship_rule (tenant_id, relationship_type_id, source_entity_type_id, target_entity_type_id) VALUES
  -- groups contain items (any subtype of demo_item), items contain items
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000014', 'aa000000-0000-0000-0000-000000000012'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000012', 'aa000000-0000-0000-0000-000000000012');

INSERT INTO core.taxonomy (id, tenant_id, key, name, entity_class_keys, allow_multiple) VALUES
  ('aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000000', 'demo_classification', 'Demo classification', '{asset,system}', false);
INSERT INTO core.taxonomy_term (id, tenant_id, taxonomy_id, parent_term_id, code, name) VALUES
  ('aa000000-0000-0000-0000-000000000032', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000031', NULL, 'T1', 'Term one'),
  ('aa000000-0000-0000-0000-000000000033', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000032', 'T1.1', 'Term one point one');

INSERT INTO core.role (id, tenant_id, key, name, permissions) VALUES
  ('aa000000-0000-0000-0000-000000000041', 'aa000000-0000-0000-0000-000000000000', 'editor', 'Editor', '{records.write}');
INSERT INTO core.principal (id, tenant_id, display_name) VALUES
  ('aa000000-0000-0000-0000-000000000051', 'aa000000-0000-0000-0000-000000000000', 'Demo user A');

-- Tenant B configuration (one type, one entity)
INSERT INTO core.entity_type (id, tenant_id, entity_class_key, key, name) VALUES
  ('bb000000-0000-0000-0000-000000000012', 'bb000000-0000-0000-0000-000000000000', 'asset', 'demo_item', 'Demo item');
INSERT INTO core.entity (id, tenant_id, business_id, entity_type_id, code, name) VALUES
  ('bb000000-0000-0000-0000-000000000099', 'bb000000-0000-0000-0000-000000000000', 'bb000000-0000-0000-0000-0000000000b1',
   'bb000000-0000-0000-0000-000000000012', 'B-1', 'Tenant B item');

-- ---------------------------------------------------------------------------
-- As the application role
-- ---------------------------------------------------------------------------
SET ROLE core_app;

-- No tenant context: nothing visible.
SELECT test.assert((SELECT count(*) FROM core.entity_type) = 0, 'no tenant set hides config');
SELECT test.assert((SELECT count(*) FROM core.tenant) = 0, 'no tenant set hides tenants');

-- Sign-in bootstrap works without tenant context.
SELECT test.assert(core.resolve_directory_tenant('demo_directory', 'ext-a') = 'aa000000-0000-0000-0000-000000000000',
                   'directory resolves to tenant A');
SELECT test.assert(core.resolve_directory_tenant('demo_directory', 'unknown') IS NULL, 'unknown directory resolves to NULL');

SELECT set_config('app.tenant_id', 'aa000000-0000-0000-0000-000000000000', false);
SELECT set_config('app.principal_id', 'aa000000-0000-0000-0000-000000000051', false);

SELECT test.assert((SELECT count(*) FROM core.tenant) = 1, 'sees own tenant only');
SELECT test.assert((SELECT count(*) FROM core.entity_type) = 6, 'sees only tenant A types');
SELECT test.assert(NOT EXISTS (SELECT 1 FROM core.entity WHERE id = 'bb000000-0000-0000-0000-000000000099'),
                   'tenant B entity hidden');

-- Writes into another tenant are rejected.
SELECT test.expect_error($$INSERT INTO core.business (tenant_id, key, name)
  VALUES ('bb000000-0000-0000-0000-000000000000', 'sneaky', 'x')$$, '%row-level security%');
SELECT test.expect_error($$INSERT INTO core.tenant (key, name) VALUES ('t3', 'x')$$, '%permission denied%');

-- Referencing another tenant's configuration is rejected by the tenant-scoped FK.
SELECT test.expect_error($$INSERT INTO core.entity (tenant_id, business_id, entity_type_id, name)
  VALUES ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
          'bb000000-0000-0000-0000-000000000012', 'x')$$, '%not found in this tenant%');

-- Project: class check, initial workflow state. Required attributes are not
-- enforced on write (completeness is checked at state changes).
SELECT test.assert(core.missing_required_attributes('aa000000-0000-0000-0000-000000000011', '{}') = '{start_date}',
                   'missing required attributes are reported');
SELECT test.assert(core.missing_required_attributes('aa000000-0000-0000-0000-000000000011', '{"start_date": "2026-01-15"}') = '{}',
                   'complete attributes report nothing missing');
SELECT test.expect_error($$INSERT INTO core.project (tenant_id, business_id, project_type_id, code, name, attributes)
  VALUES ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
          'aa000000-0000-0000-0000-000000000014', 'P1', 'Demo', '{}')$$, '%entity class "project"%');
SELECT test.expect_error($$INSERT INTO core.project (tenant_id, business_id, project_type_id, code, name, attributes)
  VALUES ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
          'aa000000-0000-0000-0000-000000000011', 'P1', 'Demo', '{"start_date": "2026-02-30"}')$$, '%expected a date%');

INSERT INTO core.project (id, tenant_id, business_id, project_type_id, code, name, attributes)
VALUES ('aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-000000000000',
        'aa000000-0000-0000-0000-0000000000b1', 'aa000000-0000-0000-0000-000000000011',
        'P1', 'Demo project one', '{"start_date": "2026-01-15"}');
INSERT INTO core.project_config_pin (tenant_id, project_id, config_package_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-0000000000c1');
SELECT test.assert((SELECT workflow_state_id FROM core.project WHERE code = 'P1') = 'aa000000-0000-0000-0000-0000000000a1',
                   'project gets the initial workflow state');
SELECT test.assert((SELECT created_by FROM core.project WHERE code = 'P1') = 'aa000000-0000-0000-0000-000000000051',
                   'created_by taken from app.principal_id');

-- Entities: abstract type, attribute validation, inheritance.
\set ent 'INSERT INTO core.entity (tenant_id, business_id, project_id, entity_type_id, code, name, attributes) VALUES (''aa000000-0000-0000-0000-000000000000'', ''aa000000-0000-0000-0000-0000000000b1'', ''aa000000-0000-0000-0000-000000000061'', '
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000012', 'X', 'x', '{"serial": "A1"}')$$, '%abstract%');
SELECT test.assert(core.missing_required_attributes('aa000000-0000-0000-0000-000000000013', '{"serial": "  "}') = '{serial}',
                   'blank text counts as not set for completeness');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "nope": 1}')$$, '%"nope": not defined%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": 5}')$$, '%"serial": expected text%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "lower"}')$$, '%pattern%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "count": 1.5}')$$, '%expected an integer%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "count": 101}')$$, '%must be <= 100%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "size": "medium"}')$$, '%not an allowed option%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "rating": 5}')$$, '%expected {"value"%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "rating": {"value": 1, "unit": "w"}}')$$, '%unit "w" is not allowed%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000016', 'X', 'x', '{"subject": "aa000000-0000-0000-0000-000000000071", "performed_at": "2026-03-01T10:00:00"}')$$, '%time zone offset%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "tags": "one"}')$$, '%expected a list%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'X', 'x', '{"serial": "A1", "tags": ["ok", 2]}')$$, '%expected text%');

INSERT INTO core.entity (id, tenant_id, business_id, project_id, entity_type_id, code, name, attributes) VALUES
  ('aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
   'aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-000000000013', 'P1-DS-0001', 'Item one',
   '{"serial": "SN-001", "count": 3, "size": "large", "rating": {"value": 7.5, "unit": "u"}, "tags": ["a", "b"]}'),
  ('aa000000-0000-0000-0000-000000000072', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
   'aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-000000000013', 'P1-DS-0002', 'Item two',
   '{"serial": "SN-002", "count": null}'),
  ('aa000000-0000-0000-0000-000000000073', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
   'aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-000000000013', 'P1-DS-0003', 'Item three',
   '{"serial": "SN-003"}'),
  ('aa000000-0000-0000-0000-000000000074', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
   'aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-000000000014', 'P1-DG-0001', 'Group one', '{}'),
  ('aa000000-0000-0000-0000-000000000075', 'aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
   'aa000000-0000-0000-0000-000000000061', 'aa000000-0000-0000-0000-000000000015', 'P1-DD-0001', 'Document one', '{}');

SELECT test.assert((SELECT entity_class_key FROM core.entity WHERE id = 'aa000000-0000-0000-0000-000000000071') = 'asset',
                   'entity_class_key copied from type');
SELECT test.assert((SELECT workflow_state_id FROM core.entity WHERE id = 'aa000000-0000-0000-0000-000000000071') = 'aa000000-0000-0000-0000-0000000000a1',
                   'entity gets the initial workflow state');
SELECT test.expect_error($$UPDATE core.entity SET workflow_state_id = 'aa000000-0000-0000-0000-0000000000a3'
  WHERE id = 'aa000000-0000-0000-0000-000000000071'$$, '%does not belong%');
SELECT test.expect_error($$UPDATE core.entity SET tenant_id = 'bb000000-0000-0000-0000-000000000000'
  WHERE id = 'aa000000-0000-0000-0000-000000000071'$$, '%row-level security%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000013', 'P1-DS-0001', 'dup', '{"serial": "A1"}')$$, '%duplicate key%');

-- Attribute query through the GIN index path.
SELECT test.assert((SELECT count(*) FROM core.entity WHERE attributes @> '{"size": "large"}') = 1, 'jsonb containment query');

-- Reference attributes: must exist, be visible, and be of the right type.
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000016', 'C1', 'c', '{"subject": "bb000000-0000-0000-0000-000000000099"}')$$, '%referenced record not found%');
SELECT test.expect_error(:'ent' || $$'aa000000-0000-0000-0000-000000000016', 'C1', 'c', '{"subject": "aa000000-0000-0000-0000-000000000074"}')$$, '%referenced record not found%');
INSERT INTO core.entity (tenant_id, business_id, project_id, entity_type_id, code, name, attributes) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1', 'aa000000-0000-0000-0000-000000000061',
   'aa000000-0000-0000-0000-000000000016', 'C1', 'Check one',
   '{"subject": "aa000000-0000-0000-0000-000000000071", "passed": true, "performed_at": "2026-03-01T10:00:00+10:00"}');

-- Relationships: rules (with subtype matching), cardinality, cycles.
\set rel 'INSERT INTO core.relationship (tenant_id, relationship_type_id, source_entity_id, target_entity_id) VALUES (''aa000000-0000-0000-0000-000000000000'', '
SELECT test.expect_error(:'rel' || $$'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000074')$$, '%not allowed between%');
INSERT INTO core.relationship (tenant_id, relationship_type_id, source_entity_id, target_entity_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000074', 'aa000000-0000-0000-0000-000000000071'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000072'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000072', 'aa000000-0000-0000-0000-000000000073'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000022', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000075'),
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000022', 'aa000000-0000-0000-0000-000000000072', 'aa000000-0000-0000-0000-000000000075');
SELECT test.expect_error(:'rel' || $$'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000074', 'aa000000-0000-0000-0000-000000000072')$$, '%target already has a source%');
-- 73 -> 71 would close 71 -> 72 -> 73 -> 71. Remove 72's parent first so cardinality isn't what fails.
DELETE FROM core.relationship WHERE relationship_type_id = 'aa000000-0000-0000-0000-000000000021'
  AND source_entity_id = 'aa000000-0000-0000-0000-000000000074';
SELECT test.expect_error(:'rel' || $$'aa000000-0000-0000-0000-000000000021', 'aa000000-0000-0000-0000-000000000073', 'aa000000-0000-0000-0000-000000000071')$$, '%would create a cycle%');

-- Edge to another tenant's entity: blocked by the tenant-scoped FK.
SELECT test.expect_error(:'rel' || $$'aa000000-0000-0000-0000-000000000022', 'aa000000-0000-0000-0000-000000000071', 'bb000000-0000-0000-0000-000000000099')$$, '%foreign key%');

-- Classifications: class scope and single-term taxonomies.
INSERT INTO core.entity_classification (tenant_id, entity_id, taxonomy_id, taxonomy_term_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000033');
SELECT test.expect_error($$INSERT INTO core.entity_classification (tenant_id, entity_id, taxonomy_id, taxonomy_term_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000032')$$,
  '%one term per entity%');
SELECT test.expect_error($$INSERT INTO core.entity_classification (tenant_id, entity_id, taxonomy_id, taxonomy_term_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000075', 'aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000032')$$,
  '%does not apply to entity class "document"%');

-- Grouping terms cannot classify records.
RESET ROLE;
UPDATE core.taxonomy_term SET is_selectable = false WHERE id = 'aa000000-0000-0000-0000-000000000032';
SET ROLE core_app;
DELETE FROM core.entity_classification WHERE entity_id = 'aa000000-0000-0000-0000-000000000071';
SELECT test.expect_error($$INSERT INTO core.entity_classification (tenant_id, entity_id, taxonomy_id, taxonomy_term_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000032')$$,
  '%grouping term%');
INSERT INTO core.entity_classification (tenant_id, entity_id, taxonomy_id, taxonomy_term_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000071', 'aa000000-0000-0000-0000-000000000031', 'aa000000-0000-0000-0000-000000000033');

-- Type inheritance: no cycles, no class change across parent.
SELECT test.expect_error($$UPDATE core.entity_type SET parent_type_id = 'aa000000-0000-0000-0000-000000000013'
  WHERE id = 'aa000000-0000-0000-0000-000000000012'$$, '%inheritance cycle%');
SELECT test.expect_error($$UPDATE core.entity_type SET parent_type_id = 'aa000000-0000-0000-0000-000000000014'
  WHERE id = 'aa000000-0000-0000-0000-000000000013'$$, '%parent type must have entity class%');

-- Naming counters are per scope and monotonic.
SELECT test.assert(core.next_sequence_value('aa000000-0000-0000-0000-0000000000d1', 'P1|DS') = 1, 'first value');
SELECT test.assert(core.next_sequence_value('aa000000-0000-0000-0000-0000000000d1', 'P1|DS') = 2, 'second value');
SELECT test.assert(core.next_sequence_value('aa000000-0000-0000-0000-0000000000d1', 'P1|DG') = 1, 'separate scope');

-- Memberships and files.
INSERT INTO core.membership (tenant_id, principal_id, role_id, business_id, project_id) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000051', 'aa000000-0000-0000-0000-000000000041',
   'aa000000-0000-0000-0000-0000000000b1', 'aa000000-0000-0000-0000-000000000061');
INSERT INTO core.file_object (id, tenant_id, storage_provider, external_ref, file_name) VALUES
  ('aa000000-0000-0000-0000-000000000081', 'aa000000-0000-0000-0000-000000000000', 'demo_store', 'ref-1', 'one.pdf'),
  ('aa000000-0000-0000-0000-000000000082', 'aa000000-0000-0000-0000-000000000000', 'demo_store', 'ref-2', 'two.pdf');
INSERT INTO core.entity_file (tenant_id, entity_id, file_object_id, role, revision) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000075', 'aa000000-0000-0000-0000-000000000081', 'primary', 'A');
SELECT test.expect_error($$INSERT INTO core.entity_file (tenant_id, entity_id, file_object_id, role, revision) VALUES
  ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-000000000075', 'aa000000-0000-0000-0000-000000000082', 'primary', 'B')$$,
  '%duplicate key%');

-- Audit trail is written and tenant-scoped; app cannot rewrite it.
SELECT test.assert((SELECT count(*) FROM core.audit_event WHERE table_name = 'entity') >= 6, 'audit rows written');
SELECT test.expect_error($$DELETE FROM core.audit_event$$, '%permission denied%');

-- Switch to tenant B: none of tenant A's data is visible.
SELECT set_config('app.tenant_id', 'bb000000-0000-0000-0000-000000000000', false);
SELECT test.assert((SELECT count(*) FROM core.entity) = 1, 'tenant B sees only its entity');
SELECT test.assert((SELECT count(*) FROM core.project) = 0, 'tenant B sees no projects');
SELECT test.assert(NOT EXISTS (SELECT 1 FROM core.audit_event WHERE table_name = 'project'), 'tenant B sees no tenant A audit rows');
SELECT test.assert(EXISTS (SELECT 1 FROM core.audit_event WHERE table_name = 'entity'), 'tenant B sees its own audit rows');
SELECT test.assert((SELECT count(*) FROM core.relationship) = 0, 'tenant B sees no relationships');

RESET ROLE;

-- Even with RLS bypassed (superuser), FKs keep tenants from referencing each other.
SELECT test.expect_error($$INSERT INTO core.entity (tenant_id, business_id, entity_type_id, name)
  VALUES ('aa000000-0000-0000-0000-000000000000', 'aa000000-0000-0000-0000-0000000000b1',
          'bb000000-0000-0000-0000-000000000012', 'x')$$, '%foreign key%');
SELECT test.expect_error($$INSERT INTO core.entity (tenant_id, business_id, entity_type_id, name)
  VALUES ('aa000000-0000-0000-0000-000000000000', 'bb000000-0000-0000-0000-0000000000b1',
          'aa000000-0000-0000-0000-000000000014', 'x')$$, '%foreign key%');

SELECT 'ok: 001_model_and_isolation';
