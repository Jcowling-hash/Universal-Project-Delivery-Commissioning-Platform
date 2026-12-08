import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import type { ErrorObject, ValidateFunction } from 'ajv';
import type { DefinitionKind } from './types.js';

type AjvCtor = typeof Ajv2020Module.default;
type AjvInstance = InstanceType<AjvCtor>;
// CommonJS interop: the default export may arrive as the module object or the class itself.
const Ajv2020 = ((Ajv2020Module as unknown as { default?: AjvCtor }).default ?? Ajv2020Module) as AjvCtor;
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (
  ajv: AjvInstance,
) => AjvInstance;

export const SCHEMA_BASE_URI = 'https://schemas.platform.local/config/v1/';

export const SCHEMA_FILES = {
  common: 'common.schema.json',
  manifest: 'manifest.schema.json',
  document: 'document.schema.json',
  EntityType: 'entity-type.schema.json',
  Taxonomy: 'taxonomy.schema.json',
  NamingScheme: 'naming-scheme.schema.json',
  Workflow: 'workflow.schema.json',
  InspectionTemplate: 'inspection-template.schema.json',
  Register: 'register.schema.json',
  DocumentStructure: 'document-structure.schema.json',
  RelationshipType: 'relationship-type.schema.json',
  Role: 'role.schema.json',
  UnitSet: 'unit-set.schema.json',
  Rule: 'rule.schema.json',
} as const;

/** Absolute directory holding the JSON Schema files (works from src/ and dist/). */
export const SCHEMA_DIR = fileURLToPath(new URL('../schemas/', import.meta.url));

export function readSchema(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`${SCHEMA_DIR}${file}`, 'utf8')) as Record<string, unknown>;
}

export function createAjv(): AjvInstance {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false, useDefaults: false });
  addFormats(ajv);
  return ajv;
}

export interface SchemaValidators {
  ajv: AjvInstance;
  manifest: ValidateFunction;
  document: ValidateFunction;
  definition: Record<DefinitionKind, ValidateFunction>;
}

let cached: SchemaValidators | undefined;

export function schemaValidators(): SchemaValidators {
  if (cached) return cached;
  const ajv = createAjv();
  for (const file of Object.values(SCHEMA_FILES)) ajv.addSchema(readSchema(file));
  const get = (file: string): ValidateFunction => {
    const fn = ajv.getSchema(`${SCHEMA_BASE_URI}${file}`);
    if (!fn) throw new Error(`Schema ${file} failed to compile`);
    return fn;
  };
  cached = {
    ajv,
    manifest: get(SCHEMA_FILES.manifest),
    document: get(SCHEMA_FILES.document),
    definition: {
      EntityType: get(SCHEMA_FILES.EntityType),
      Taxonomy: get(SCHEMA_FILES.Taxonomy),
      NamingScheme: get(SCHEMA_FILES.NamingScheme),
      Workflow: get(SCHEMA_FILES.Workflow),
      InspectionTemplate: get(SCHEMA_FILES.InspectionTemplate),
      Register: get(SCHEMA_FILES.Register),
      DocumentStructure: get(SCHEMA_FILES.DocumentStructure),
      RelationshipType: get(SCHEMA_FILES.RelationshipType),
      Role: get(SCHEMA_FILES.Role),
      UnitSet: get(SCHEMA_FILES.UnitSet),
      Rule: get(SCHEMA_FILES.Rule),
    },
  };
  return cached;
}

export function describeAjvErrors(errors: ErrorObject[] | null | undefined): { location: string; message: string }[] {
  return (errors ?? [])
    .filter((e) => e.keyword !== 'if')
    .map((e) => {
      let message = e.message ?? 'is invalid';
      if (e.keyword === 'additionalProperties') message = `unknown property "${String(e.params['additionalProperty'])}"`;
      if (e.keyword === 'enum') message = `must be one of ${(e.params['allowedValues'] as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`;
      return { location: e.instancePath || '/', message };
    });
}
