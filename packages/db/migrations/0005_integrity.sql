-- 0005_integrity: rules the relational structure cannot express on its own.
--   * entity type inheritance (same class, no cycles)
--   * schema-driven attribute validation for projects, entities and edges
--   * workflow state membership and initial state
--   * relationship rules, cardinality and acyclicity
--   * classification scope
-- All functions run as the caller, so every lookup is filtered by RLS and a
-- record can never validate against another tenant's configuration.

-- ---------------------------------------------------------------------------
-- Type lineage
-- ---------------------------------------------------------------------------

-- The type itself (depth 0) and its ancestors (depth 1, 2, ...).
CREATE FUNCTION core.entity_type_lineage(p_entity_type_id uuid)
RETURNS TABLE (entity_type_id uuid, depth integer)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT t.id, t.parent_type_id, 0 AS depth
      FROM core.entity_type t WHERE t.id = p_entity_type_id
    UNION ALL
    SELECT p.id, p.parent_type_id, up.depth + 1
      FROM core.entity_type p JOIN up ON p.id = up.parent_type_id
     WHERE up.depth < 32
  )
  SELECT id, depth FROM up
$$;

CREATE FUNCTION core.is_type_or_subtype(p_entity_type_id uuid, p_ancestor_type_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM core.entity_type_lineage(p_entity_type_id) l
     WHERE l.entity_type_id = p_ancestor_type_id)
$$;

CREATE FUNCTION core.entity_type_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_parent_class core.config_key;
BEGIN
  IF NEW.parent_type_id IS NOT NULL THEN
    SELECT entity_class_key INTO v_parent_class
      FROM core.entity_type WHERE id = NEW.parent_type_id;
    IF v_parent_class IS DISTINCT FROM NEW.entity_class_key THEN
      RAISE EXCEPTION 'entity type "%": parent type must have entity class "%"',
        NEW.key, NEW.entity_class_key USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND EXISTS (
         SELECT 1 FROM core.entity_type_lineage(NEW.parent_type_id) l
          WHERE l.entity_type_id = NEW.id) THEN
      RAISE EXCEPTION 'entity type "%": inheritance cycle', NEW.key
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.entity_class_key <> OLD.entity_class_key THEN
    RAISE EXCEPTION 'entity type "%": entity class cannot change', NEW.key
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER entity_type_check BEFORE INSERT OR UPDATE ON core.entity_type
  FOR EACH ROW EXECUTE FUNCTION core.entity_type_check();

-- ---------------------------------------------------------------------------
-- Attribute validation
-- ---------------------------------------------------------------------------

-- Effective attribute definitions of a type: its own plus inherited ones.
-- A subtype may redefine an inherited key; the nearest definition wins.
CREATE FUNCTION core.effective_attribute_definitions(p_entity_type_id uuid)
RETURNS SETOF core.attribute_definition
LANGUAGE sql STABLE AS $$
  SELECT DISTINCT ON (a.key) a.*
    FROM core.attribute_definition a
    JOIN core.entity_type_lineage(p_entity_type_id) l ON l.entity_type_id = a.entity_type_id
   WHERE a.is_active
   ORDER BY a.key, l.depth
$$;

CREATE FUNCTION core.attribute_error(p_key text, p_message text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'attribute "%": %', p_key, p_message
    USING ERRCODE = 'check_violation', HINT = 'core.attribute_validation';
END
$$;

CREATE FUNCTION core.validate_attribute_value(d core.attribute_definition, v jsonb)
RETURNS void LANGUAGE plpgsql STABLE AS $$
DECLARE
  t      text := jsonb_typeof(v);
  s      text := v #>> '{}';
  n      numeric;
  rules  jsonb := d.validation;
BEGIN
  IF d.data_type = 'text' THEN
    IF t <> 'string' THEN PERFORM core.attribute_error(d.key, 'expected text'); END IF;
  ELSIF d.data_type IN ('integer', 'decimal') THEN
    IF t <> 'number' THEN PERFORM core.attribute_error(d.key, 'expected a number'); END IF;
    n := s::numeric;
    IF d.data_type = 'integer' AND n <> trunc(n) THEN
      PERFORM core.attribute_error(d.key, 'expected an integer');
    END IF;
  ELSIF d.data_type = 'boolean' THEN
    IF t <> 'boolean' THEN PERFORM core.attribute_error(d.key, 'expected true or false'); END IF;
  ELSIF d.data_type = 'date' THEN
    IF t <> 'string' OR s !~ '^\d{4}-\d{2}-\d{2}$' OR NOT pg_input_is_valid(s, 'date') THEN
      PERFORM core.attribute_error(d.key, 'expected a date (YYYY-MM-DD)');
    END IF;
  ELSIF d.data_type = 'datetime' THEN
    IF t <> 'string' OR s !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$'
       OR NOT pg_input_is_valid(s, 'timestamptz') THEN
      PERFORM core.attribute_error(d.key, 'expected an ISO 8601 date-time with a time zone offset');
    END IF;
  ELSIF d.data_type = 'option' THEN
    IF t <> 'string' OR NOT EXISTS (
         SELECT 1 FROM core.option_item o
          WHERE o.option_set_id = d.option_set_id AND o.value = s AND o.is_active) THEN
      PERFORM core.attribute_error(d.key, format('"%s" is not an allowed option', s));
    END IF;
  ELSIF d.data_type = 'reference' THEN
    IF t <> 'string' OR NOT pg_input_is_valid(s, 'uuid') THEN
      PERFORM core.attribute_error(d.key, 'expected a record id');
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM core.entity e
          WHERE e.id = s::uuid
            AND core.is_type_or_subtype(e.entity_type_id, d.reference_entity_type_id)) THEN
      PERFORM core.attribute_error(d.key, 'referenced record not found or of the wrong type');
    END IF;
  ELSIF d.data_type = 'quantity' THEN
    IF t <> 'object' OR jsonb_typeof(v -> 'value') IS DISTINCT FROM 'number'
       OR (v ? 'unit' AND jsonb_typeof(v -> 'unit') <> 'string') THEN
      PERFORM core.attribute_error(d.key, 'expected {"value": number, "unit": text}');
    END IF;
    n := (v ->> 'value')::numeric;
    IF rules ? 'units' AND v ? 'unit' AND NOT (rules -> 'units') ? (v ->> 'unit') THEN
      PERFORM core.attribute_error(d.key, format('unit "%s" is not allowed', v ->> 'unit'));
    END IF;
  END IF;
  -- 'json' accepts any value.

  IF n IS NOT NULL THEN
    IF rules ? 'min' AND n < (rules ->> 'min')::numeric THEN
      PERFORM core.attribute_error(d.key, format('must be >= %s', rules ->> 'min'));
    END IF;
    IF rules ? 'max' AND n > (rules ->> 'max')::numeric THEN
      PERFORM core.attribute_error(d.key, format('must be <= %s', rules ->> 'max'));
    END IF;
  END IF;

  IF d.data_type = 'text' THEN
    IF rules ? 'min_length' AND length(s) < (rules ->> 'min_length')::int THEN
      PERFORM core.attribute_error(d.key, format('must be at least %s characters', rules ->> 'min_length'));
    END IF;
    IF rules ? 'max_length' AND length(s) > (rules ->> 'max_length')::int THEN
      PERFORM core.attribute_error(d.key, format('must be at most %s characters', rules ->> 'max_length'));
    END IF;
    IF rules ? 'pattern' AND s !~ (rules ->> 'pattern') THEN
      PERFORM core.attribute_error(d.key, 'does not match the required pattern');
    END IF;
  END IF;
END
$$;

-- Validates a whole attribute bag against a type. Unknown keys are rejected.
-- JSON null is treated as "not set".
CREATE FUNCTION core.validate_attributes(p_entity_type_id uuid, p_attributes jsonb)
RETURNS void LANGUAGE plpgsql STABLE AS $$
DECLARE
  d     core.attribute_definition;
  k     text;
  v     jsonb;
  elem  jsonb;
BEGIN
  FOR k IN SELECT jsonb_object_keys(p_attributes) LOOP
    IF NOT EXISTS (SELECT 1 FROM core.effective_attribute_definitions(p_entity_type_id) e
                    WHERE e.key = k) THEN
      PERFORM core.attribute_error(k, 'not defined for this type');
    END IF;
  END LOOP;

  FOR d IN SELECT * FROM core.effective_attribute_definitions(p_entity_type_id) LOOP
    v := p_attributes -> d.key;
    IF v IS NULL OR jsonb_typeof(v) = 'null'
       OR (d.is_multi AND jsonb_typeof(v) = 'array' AND jsonb_array_length(v) = 0) THEN
      IF d.is_required THEN PERFORM core.attribute_error(d.key, 'is required'); END IF;
      CONTINUE;
    END IF;
    IF d.is_multi THEN
      IF jsonb_typeof(v) <> 'array' THEN
        PERFORM core.attribute_error(d.key, 'expected a list');
      END IF;
      FOR elem IN SELECT jsonb_array_elements(v) LOOP
        PERFORM core.validate_attribute_value(d, elem);
      END LOOP;
    ELSE
      PERFORM core.validate_attribute_value(d, v);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Workflow state helpers
-- ---------------------------------------------------------------------------

-- Returns the state to store: the given one (checked against the type's
-- workflow) or, when NULL on insert, the workflow's initial state.
CREATE FUNCTION core.resolve_workflow_state(
  p_entity_type_id uuid, p_state_id uuid, p_is_insert boolean)
RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_workflow uuid;
  v_state    uuid := p_state_id;
BEGIN
  SELECT workflow_definition_id INTO v_workflow
    FROM core.entity_type WHERE id = p_entity_type_id;
  IF v_workflow IS NULL THEN
    IF v_state IS NOT NULL THEN
      RAISE EXCEPTION 'type has no workflow, so workflow_state_id must be NULL'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END IF;
  IF v_state IS NULL AND p_is_insert THEN
    SELECT id INTO v_state FROM core.workflow_state
     WHERE workflow_definition_id = v_workflow AND is_initial;
  ELSIF v_state IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM core.workflow_state
           WHERE id = v_state AND workflow_definition_id = v_workflow) THEN
    RAISE EXCEPTION 'workflow state does not belong to the type''s workflow'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN v_state;
END
$$;

-- ---------------------------------------------------------------------------
-- Project and entity triggers
-- ---------------------------------------------------------------------------
CREATE FUNCTION core.project_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_type core.entity_type;
BEGIN
  SELECT * INTO v_type FROM core.entity_type WHERE id = NEW.project_type_id;
  IF v_type.id IS NULL THEN
    RAISE EXCEPTION 'project type % not found in this tenant', NEW.project_type_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_type.entity_class_key IS DISTINCT FROM 'project' THEN
    RAISE EXCEPTION 'project type must have entity class "project"' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND (v_type.is_abstract OR NOT v_type.is_active) THEN
    RAISE EXCEPTION 'project type "%" is abstract or inactive', v_type.key USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' OR NEW.attributes IS DISTINCT FROM OLD.attributes
     OR NEW.project_type_id IS DISTINCT FROM OLD.project_type_id THEN
    PERFORM core.validate_attributes(NEW.project_type_id, NEW.attributes);
  END IF;
  NEW.workflow_state_id := core.resolve_workflow_state(
    NEW.project_type_id, NEW.workflow_state_id, TG_OP = 'INSERT');
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(NEW.created_by, core.current_principal_id());
  END IF;
  NEW.updated_by := coalesce(core.current_principal_id(), NEW.updated_by);
  RETURN NEW;
END
$$;

CREATE TRIGGER project_check BEFORE INSERT OR UPDATE ON core.project
  FOR EACH ROW EXECUTE FUNCTION core.project_check();

CREATE FUNCTION core.entity_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_type core.entity_type;
BEGIN
  SELECT * INTO v_type FROM core.entity_type WHERE id = NEW.entity_type_id;
  IF v_type.id IS NULL THEN
    RAISE EXCEPTION 'entity type % not found in this tenant', NEW.entity_type_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_type.entity_class_key = 'project' THEN
    RAISE EXCEPTION 'project types cannot be used for entities' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND (v_type.is_abstract OR NOT v_type.is_active) THEN
    RAISE EXCEPTION 'entity type "%" is abstract or inactive', v_type.key USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND v_type.entity_class_key <> OLD.entity_class_key THEN
    RAISE EXCEPTION 'an entity cannot change entity class' USING ERRCODE = 'check_violation';
  END IF;
  NEW.entity_class_key := v_type.entity_class_key;
  IF TG_OP = 'INSERT' OR NEW.attributes IS DISTINCT FROM OLD.attributes
     OR NEW.entity_type_id IS DISTINCT FROM OLD.entity_type_id THEN
    PERFORM core.validate_attributes(NEW.entity_type_id, NEW.attributes);
  END IF;
  NEW.workflow_state_id := core.resolve_workflow_state(
    NEW.entity_type_id, NEW.workflow_state_id, TG_OP = 'INSERT');
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(NEW.created_by, core.current_principal_id());
  END IF;
  NEW.updated_by := coalesce(core.current_principal_id(), NEW.updated_by);
  RETURN NEW;
END
$$;

CREATE TRIGGER entity_check BEFORE INSERT OR UPDATE ON core.entity
  FOR EACH ROW EXECUTE FUNCTION core.entity_check();

-- ---------------------------------------------------------------------------
-- Relationship rules, cardinality and acyclicity
-- ---------------------------------------------------------------------------
CREATE FUNCTION core.relationship_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_rt          core.relationship_type;
  v_src_type    uuid;
  v_tgt_type    uuid;
BEGIN
  SELECT * INTO v_rt FROM core.relationship_type WHERE id = NEW.relationship_type_id;
  SELECT entity_type_id INTO v_src_type FROM core.entity WHERE id = NEW.source_entity_id;
  SELECT entity_type_id INTO v_tgt_type FROM core.entity WHERE id = NEW.target_entity_id;

  IF EXISTS (SELECT 1 FROM core.relationship_rule r WHERE r.relationship_type_id = v_rt.id)
     AND NOT EXISTS (
       SELECT 1 FROM core.relationship_rule r
        WHERE r.relationship_type_id = v_rt.id
          AND core.is_type_or_subtype(v_src_type, r.source_entity_type_id)
          AND core.is_type_or_subtype(v_tgt_type, r.target_entity_type_id)) THEN
    RAISE EXCEPTION 'relationship "%": not allowed between these entity types', v_rt.key
      USING ERRCODE = 'check_violation';
  END IF;

  -- Serialise writes per relationship type so the checks below see a stable graph.
  IF v_rt.max_targets = 'one' OR v_rt.max_sources = 'one' OR v_rt.is_acyclic THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_rt.id::text, 0));
  END IF;

  IF v_rt.max_targets = 'one' AND EXISTS (
       SELECT 1 FROM core.relationship r
        WHERE r.relationship_type_id = v_rt.id AND r.source_entity_id = NEW.source_entity_id
          AND r.id <> NEW.id) THEN
    RAISE EXCEPTION 'relationship "%": source already has a target', v_rt.key
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_rt.max_sources = 'one' AND EXISTS (
       SELECT 1 FROM core.relationship r
        WHERE r.relationship_type_id = v_rt.id AND r.target_entity_id = NEW.target_entity_id
          AND r.id <> NEW.id) THEN
    RAISE EXCEPTION 'relationship "%": target already has a source', v_rt.key
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_rt.is_acyclic AND EXISTS (
       WITH RECURSIVE reach AS (
         SELECT r.target_entity_id AS node, 1 AS depth
           FROM core.relationship r
          WHERE r.relationship_type_id = v_rt.id AND r.source_entity_id = NEW.target_entity_id
            AND r.id <> NEW.id
         UNION
         SELECT r.target_entity_id, reach.depth + 1
           FROM core.relationship r JOIN reach ON r.source_entity_id = reach.node
          WHERE r.relationship_type_id = v_rt.id AND r.id <> NEW.id AND reach.depth < 1000
       )
       SELECT 1 FROM reach WHERE node = NEW.source_entity_id) THEN
    RAISE EXCEPTION 'relationship "%": would create a cycle', v_rt.key
      USING ERRCODE = 'check_violation';
  END IF;

  NEW.created_by := coalesce(NEW.created_by, core.current_principal_id());
  RETURN NEW;
END
$$;

CREATE TRIGGER relationship_check BEFORE INSERT OR UPDATE ON core.relationship
  FOR EACH ROW EXECUTE FUNCTION core.relationship_check();

-- ---------------------------------------------------------------------------
-- Classification scope
-- ---------------------------------------------------------------------------
CREATE FUNCTION core.entity_classification_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_tax    core.taxonomy;
  v_class  core.config_key;
BEGIN
  SELECT * INTO v_tax FROM core.taxonomy WHERE id = NEW.taxonomy_id;
  SELECT entity_class_key INTO v_class FROM core.entity WHERE id = NEW.entity_id;
  IF v_tax.entity_class_keys IS NOT NULL AND NOT (v_class = ANY (v_tax.entity_class_keys)) THEN
    RAISE EXCEPTION 'taxonomy "%" does not apply to entity class "%"', v_tax.key, v_class
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT v_tax.allow_multiple THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.entity_id::text || NEW.taxonomy_id::text, 0));
    IF EXISTS (SELECT 1 FROM core.entity_classification c
                WHERE c.entity_id = NEW.entity_id AND c.taxonomy_id = NEW.taxonomy_id
                  AND c.taxonomy_term_id <> NEW.taxonomy_term_id) THEN
      RAISE EXCEPTION 'taxonomy "%" allows one term per entity', v_tax.key
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER entity_classification_check BEFORE INSERT OR UPDATE ON core.entity_classification
  FOR EACH ROW EXECUTE FUNCTION core.entity_classification_check();
