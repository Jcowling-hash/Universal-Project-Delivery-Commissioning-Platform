import type { AttributeDefinition } from './types.js';

export type JsonSchema = Record<string, unknown>;

/**
 * JSON Schema for one attribute value. This mapping is the contract shared with
 * persistence: a database-side validator must accept exactly the same values.
 */
export function attributeValueSchema(attr: AttributeDefinition): JsonSchema {
  const v = attr.validation ?? {};
  let schema: JsonSchema;
  switch (attr.dataType) {
    case 'text':
      schema = { type: 'string' };
      if (v.minLength !== undefined) schema['minLength'] = v.minLength;
      if (v.maxLength !== undefined) schema['maxLength'] = v.maxLength;
      if (v.pattern !== undefined) schema['pattern'] = v.pattern;
      break;
    case 'integer':
    case 'decimal':
      schema = { type: attr.dataType === 'integer' ? 'integer' : 'number' };
      if (v.min !== undefined) schema['minimum'] = v.min;
      if (v.max !== undefined) schema['maximum'] = v.max;
      break;
    case 'boolean':
      schema = { type: 'boolean' };
      break;
    case 'date':
      schema = { type: 'string', format: 'date' };
      break;
    case 'datetime':
      schema = { type: 'string', format: 'date-time' };
      break;
    case 'option':
      // Only active (non-deprecated) options are accepted, matching the database validator.
      schema = { type: 'string', enum: (attr.optionSet ?? []).filter((o) => !o.deprecated).map((o) => o.value) };
      break;
    case 'reference':
      schema = { type: 'string', format: 'uuid' };
      break;
    case 'quantity': {
      const value: JsonSchema = { type: 'number' };
      if (v.min !== undefined) value['minimum'] = v.min;
      if (v.max !== undefined) value['maximum'] = v.max;
      const unit: JsonSchema = attr.units?.length ? { type: 'string', enum: attr.units } : { type: 'string' };
      schema = { type: 'object', additionalProperties: false, required: ['value'], properties: { value, unit } };
      break;
    }
    case 'json':
      schema = {};
      break;
  }
  return attr.isMulti ? { type: 'array', uniqueItems: true, items: schema } : schema;
}

/**
 * Property schema inside an attribute bag. Writes validate shape only: null, a
 * missing key and an empty list all mean "not set" and are always accepted.
 * Required attributes are enforced by the completeness check (see
 * completeness.ts), which workflow "complete" guards run at state changes.
 */
export function attributePropertySchema(attr: AttributeDefinition): JsonSchema {
  return { anyOf: [{ type: 'null' }, attributeValueSchema(attr)] };
}

/** JSON Schema for a record's attribute bag (shape only) given its effective attribute definitions. */
export function attributeBagSchema(
  attributes: readonly AttributeDefinition[],
  options: { allowUnknown?: boolean; title?: string } = {},
): JsonSchema {
  const schema: JsonSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: options.allowUnknown ?? false,
    properties: Object.fromEntries(attributes.map((a) => [a.key, attributePropertySchema(a)])),
  };
  if (options.title) schema['title'] = options.title;
  return schema;
}

/** Merge inherited attribute lists, ancestors first; a descendant's definition replaces its ancestor's by key. */
export function mergeAttributes(chain: readonly (readonly AttributeDefinition[] | undefined)[]): AttributeDefinition[] {
  const merged = new Map<string, AttributeDefinition>();
  for (const list of chain) for (const attr of list ?? []) merged.set(attr.key, attr);
  return [...merged.values()];
}
