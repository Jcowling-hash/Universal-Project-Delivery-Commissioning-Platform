-- 0008_attribute_validation_alignment: match the configuration engine's validator.
--   * datetime values must carry a time zone offset (Z or +hh:mm / -hh:mm)
--   * quantity attributes may restrict units with validation.units (array of strings)

CREATE OR REPLACE FUNCTION core.validate_attribute_value(d core.attribute_definition, v jsonb)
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

COMMENT ON COLUMN core.attribute_definition.validation IS
  'Keys understood by core.validate_attributes: min, max, min_length, max_length, pattern, units.';
