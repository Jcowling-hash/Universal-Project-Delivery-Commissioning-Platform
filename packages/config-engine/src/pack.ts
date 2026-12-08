import { createHash } from 'node:crypto';
import type { ValidateFunction } from 'ajv';
import { attributeBagSchema, mergeAttributes, type JsonSchema } from './attributes.js';
import { compileNamingScheme, type CompiledNamingScheme } from './naming/scheme.js';
import { canonicalJson } from './paths.js';
import { createAjv, describeAjvErrors } from './schemas.js';
import {
  DEFINITION_KINDS,
  type AttributeDefinition,
  type DefinitionByKind,
  type DefinitionKind,
  type EntityTypeDef,
  type PackManifest,
  type TaxonomyTerm,
} from './types.js';
import { WorkflowMachine } from './workflow/machine.js';

export interface FlatTerm {
  taxonomy: string;
  term: TaxonomyTerm;
  parent?: string;
  /** Term keys from the root to this term, inclusive. */
  lineage: string[];
}

export interface DefinitionEntry<K extends DefinitionKind> {
  kind: K;
  definition: DefinitionByKind[K];
  /** Document the definition was loaded from. */
  document: string;
}

type Store = { [K in DefinitionKind]: Map<string, DefinitionEntry<K>> };

export function emptyStore(): Store {
  return Object.fromEntries(DEFINITION_KINDS.map((k) => [k, new Map()])) as unknown as Store;
}

/**
 * An immutable, validated configuration pack. Construct through the loader,
 * which runs schema and cross-reference validation first.
 */
export class ConfigPack {
  readonly manifest: PackManifest;
  /** sha256 over the canonical manifest and definitions. Identifies content for an id@version. */
  readonly checksum: string;
  private readonly store: Store;
  private readonly namingCache = new Map<string, CompiledNamingScheme>();
  private readonly workflowCache = new Map<string, WorkflowMachine>();
  private readonly attributeValidatorCache = new Map<string, ValidateFunction>();
  private readonly termCache = new Map<string, Map<string, FlatTerm>>();
  private ajv: ReturnType<typeof createAjv> | undefined;

  constructor(manifest: PackManifest, store: Store) {
    this.manifest = manifest;
    this.store = store;
    this.checksum = computeChecksum(manifest, store);
    Object.freeze(this.manifest);
  }

  get id(): string {
    return this.manifest.id;
  }

  get version(): string {
    return this.manifest.version;
  }

  get ref(): string {
    return `${this.id}@${this.version}`;
  }

  has(kind: DefinitionKind, key: string): boolean {
    return this.store[kind].has(key);
  }

  find<K extends DefinitionKind>(kind: K, key: string): DefinitionByKind[K] | undefined {
    return this.store[kind].get(key)?.definition;
  }

  get<K extends DefinitionKind>(kind: K, key: string): DefinitionByKind[K] {
    const def = this.find(kind, key);
    if (!def) throw new Error(`${this.ref} has no ${kind} "${key}"`);
    return def;
  }

  list<K extends DefinitionKind>(kind: K): DefinitionByKind[K][] {
    return [...this.store[kind].values()].map((e) => e.definition);
  }

  entries<K extends DefinitionKind>(kind: K): DefinitionEntry<K>[] {
    return [...this.store[kind].values()];
  }

  // ---- Entity types ----------------------------------------------------

  entityTypesOfClass(entityClass: string): EntityTypeDef[] {
    return this.list('EntityType').filter((t) => t.entityClass === entityClass);
  }

  /** The type and its ancestors, nearest first. */
  lineage(entityTypeKey: string): EntityTypeDef[] {
    const out: EntityTypeDef[] = [];
    const seen = new Set<string>();
    let current: EntityTypeDef | undefined = this.get('EntityType', entityTypeKey);
    while (current && !seen.has(current.key)) {
      out.push(current);
      seen.add(current.key);
      current = current.parent ? this.find('EntityType', current.parent) : undefined;
    }
    return out;
  }

  /** The type and every type that inherits from it. */
  descendants(entityTypeKey: string): Set<string> {
    const out = new Set<string>([entityTypeKey]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of this.list('EntityType')) {
        if (t.parent && out.has(t.parent) && !out.has(t.key)) {
          out.add(t.key);
          grew = true;
        }
      }
    }
    return out;
  }

  /** Nearest value of a property along the inheritance chain. */
  inherited<P extends keyof EntityTypeDef>(entityTypeKey: string, property: P): EntityTypeDef[P] | undefined {
    for (const t of this.lineage(entityTypeKey)) if (t[property] !== undefined) return t[property];
    return undefined;
  }

  effectiveAttributes(entityTypeKey: string): AttributeDefinition[] {
    return mergeAttributes(this.lineage(entityTypeKey).reverse().map((t) => t.attributes));
  }

  attributeSchema(entityTypeKey: string, options: { allowUnknown?: boolean } = {}): JsonSchema {
    return attributeBagSchema(this.effectiveAttributes(entityTypeKey), { ...options, title: `${this.ref} ${entityTypeKey} attributes` });
  }

  /** Validate a record's attribute bag against the type's effective (inherited) definitions. */
  validateAttributes(entityTypeKey: string, values: unknown): { valid: boolean; errors: { location: string; message: string }[] } {
    let fn = this.attributeValidatorCache.get(entityTypeKey);
    if (!fn) {
      this.ajv ??= createAjv();
      fn = this.ajv.compile(this.attributeSchema(entityTypeKey));
      this.attributeValidatorCache.set(entityTypeKey, fn);
    }
    const valid = fn(values) as boolean;
    return { valid, errors: valid ? [] : describeAjvErrors(fn.errors) };
  }

  // ---- Taxonomies --------------------------------------------------------

  terms(taxonomyKey: string): Map<string, FlatTerm> {
    let map = this.termCache.get(taxonomyKey);
    if (map) return map;
    map = new Map();
    const walk = (terms: TaxonomyTerm[], lineage: string[], parent?: string) => {
      for (const term of terms) {
        const flat: FlatTerm = { taxonomy: taxonomyKey, term, lineage: [...lineage, term.key] };
        if (parent) flat.parent = parent;
        map!.set(term.key, flat);
        walk(term.children ?? [], flat.lineage, term.key);
      }
    };
    walk(this.get('Taxonomy', taxonomyKey).terms, []);
    this.termCache.set(taxonomyKey, map);
    return map;
  }

  term(taxonomyKey: string, termKey: string): TaxonomyTerm {
    const t = this.terms(taxonomyKey).get(termKey);
    if (!t) throw new Error(`${this.ref} taxonomy "${taxonomyKey}" has no term "${termKey}"`);
    return t.term;
  }

  // ---- Compiled engines ----------------------------------------------------

  naming(key: string): CompiledNamingScheme {
    let c = this.namingCache.get(key);
    if (!c) {
      c = compileNamingScheme(this.get('NamingScheme', key));
      this.namingCache.set(key, c);
    }
    return c;
  }

  /** Naming scheme for an entity type, inherited from ancestors when not set. */
  namingFor(entityTypeKey: string): CompiledNamingScheme | undefined {
    const key = this.inherited(entityTypeKey, 'naming');
    return key ? this.naming(key) : undefined;
  }

  workflow(key: string): WorkflowMachine {
    let m = this.workflowCache.get(key);
    if (!m) {
      m = new WorkflowMachine(this.get('Workflow', key));
      this.workflowCache.set(key, m);
    }
    return m;
  }

  workflowFor(entityTypeKey: string): WorkflowMachine | undefined {
    const key = this.inherited(entityTypeKey, 'workflow');
    return key ? this.workflow(key) : undefined;
  }

  /** Plain JSON form (manifest + documents grouped by kind) for export or DB installation. */
  toJSON(): { manifest: PackManifest; checksum: string; definitions: { [K in DefinitionKind]: DefinitionByKind[K][] } } {
    const definitions = Object.fromEntries(DEFINITION_KINDS.map((k) => [k, this.list(k)])) as {
      [K in DefinitionKind]: DefinitionByKind[K][];
    };
    return { manifest: this.manifest, checksum: this.checksum, definitions };
  }
}

export function computeChecksum(manifest: PackManifest, store: Store): string {
  // Document layout is excluded: splitting the same definitions across files does not change content.
  const identity: Partial<PackManifest> = { ...manifest };
  delete identity.documents;
  const defs = Object.fromEntries(
    DEFINITION_KINDS.map((k) => [
      k,
      [...store[k].values()].map((e) => e.definition).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    ]),
  );
  return createHash('sha256').update(canonicalJson({ manifest: identity, definitions: defs })).digest('hex');
}

/** Deep-freeze a definition so packs cannot be mutated after validation. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}
