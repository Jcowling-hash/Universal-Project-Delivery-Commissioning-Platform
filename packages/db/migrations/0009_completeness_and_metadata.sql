-- 0009_completeness_and_metadata: configuration engine schema v1.1.
--
-- 1. Writes validate attribute shape only. A required attribute that is not
--    set no longer blocks an insert or update, so partial data (for example
--    an import) can be stored and completed later. Completeness is checked
--    when a record changes state (workflow "complete" guards in the
--    configuration engine). core.missing_required_attributes reports the
--    unconditionally required attributes that are not set.
-- 2. Columns for the new configuration fields: conditional requiredness,
--    units, aliases, type properties, attribute groups, naming modes,
--    relationship categories and minimums, role scopes.
-- 3. Grouping taxonomy terms (is_selectable = false) cannot classify records.

-- ---------------------------------------------------------------------------
-- Configuration columns
-- ---------------------------------------------------------------------------
ALTER TABLE core.attribute_definition
  -- Conditions (configuration engine format) under which the attribute is
  -- required for completeness. Evaluated by the application.
  ADD COLUMN required_when   jsonb CHECK (required_when IS NULL OR jsonb_typeof(required_when) = 'array'),
  ADD COLUMN dimension       core.config_key,
  ADD COLUMN canonical_unit  text;

COMMENT ON COLUMN core.attribute_definition.is_required IS
  'Required for completeness in every state. Not enforced on write; see core.missing_required_attributes.';

ALTER TABLE core.entity_type
  ADD COLUMN aliases           text[] NOT NULL DEFAULT '{}',
  ADD COLUMN properties        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(properties) = 'object'),
  ADD COLUMN attribute_groups  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attribute_groups) = 'array');

ALTER TABLE core.taxonomy_term
  ADD COLUMN aliases        text[] NOT NULL DEFAULT '{}',
  ADD COLUMN is_selectable  boolean NOT NULL DEFAULT true;

ALTER TABLE core.naming_scheme
  ADD COLUMN mode           text NOT NULL DEFAULT 'generate' CHECK (mode IN ('generate', 'validate', 'preserve')),
  ADD COLUMN unique_within  text[] NOT NULL DEFAULT '{}';

ALTER TABLE core.relationship_type
  ADD COLUMN category  core.config_key;

ALTER TABLE core.relationship_rule
  ADD COLUMN min_targets    integer NOT NULL DEFAULT 0 CHECK (min_targets >= 0),
  ADD COLUMN required_when  jsonb CHECK (required_when IS NULL OR jsonb_typeof(required_when) = 'array');

ALTER TABLE core.role
  ADD COLUMN scopes  text[] NOT NULL DEFAULT '{tenant,business,project}'
    CHECK (scopes <@ ARRAY['tenant', 'business', 'project']::text[] AND cardinality(scopes) > 0);

-- ---------------------------------------------------------------------------
-- Attribute validation: shape only on write
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION core.validate_attributes(p_entity_type_id uuid, p_attributes jsonb)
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
      CONTINUE;  -- not set: allowed on write, reported by completeness checks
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

-- Keys of unconditionally required attributes (is_required) that are not set.
-- Not set: missing, JSON null, blank text or an empty list (the same rule as
-- the configuration engine's completeness check). Conditional requirements
-- (required_when) need the record's context and are evaluated by the
-- application.
CREATE FUNCTION core.missing_required_attributes(p_entity_type_id uuid, p_attributes jsonb)
RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(d.key ORDER BY d.ordinal, d.key), '{}')
    FROM core.effective_attribute_definitions(p_entity_type_id) d
   WHERE d.is_required
     AND (p_attributes -> d.key IS NULL
          OR jsonb_typeof(p_attributes -> d.key) = 'null'
          OR (jsonb_typeof(p_attributes -> d.key) = 'string' AND btrim(p_attributes ->> d.key) = '')
          OR (jsonb_typeof(p_attributes -> d.key) = 'array' AND jsonb_array_length(p_attributes -> d.key) = 0));
$$;

-- ---------------------------------------------------------------------------
-- Classification: grouping terms cannot classify records
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION core.entity_classification_check() RETURNS trigger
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
  IF NOT (SELECT is_selectable FROM core.taxonomy_term WHERE id = NEW.taxonomy_term_id) THEN
    RAISE EXCEPTION 'taxonomy term is a grouping term and cannot classify records'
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
