import { createHash } from 'node:crypto';
import type { ValidateFunction } from 'ajv';
import { attributeBagSchema, mergeAttributes, type JsonSchema } from './attributes.js';
import {
  missingAttributes,
  missingRelationships,
  type ApplicableRelationshipRule,
  type CompletenessInput,
  type CompletenessResult,
} from './completeness.js';
import { UnitCatalogue } from './units.js';
import { RuleSet } from './rules/rules.js';
import { compileNamingScheme, type CompiledNamingScheme } from './naming/scheme.js';
import { canonicalJson } from './paths.js';
import { createAjv, describeAjvErrors } from './schemas.js';
import {
  DEFINITION_KINDS,
  type AttributeDefinition,
  type AttributeGroupDef,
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
  private unitCatalogue: UnitCatalogue | undefined;
  private ruleSet: RuleSet | undefined;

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

  /**
   * Attributes after inheritance. A quantity attribute with a dimension and no
   * explicit units accepts every unit of that dimension.
   */
  effectiveAttributes(entityTypeKey: string): AttributeDefinition[] {
    const merged = mergeAttributes(this.lineage(entityTypeKey).reverse().map((t) => t.attributes));
    return merged.map((a) => {
      if (a.dataType !== 'quantity' || !a.dimension || a.units?.length || !this.units.hasDimension(a.dimension)) return a;
      return { ...a, units: this.units.symbols(a.dimension) };
    });
  }

  /** Attribute groups after inheritance, ordered by "order" then declaration. A subtype may redefine a group by key. */
  effectiveAttributeGroups(entityTypeKey: string): AttributeGroupDef[] {
    const merged = new Map<string, AttributeGroupDef>();
    for (const t of this.lineage(entityTypeKey).reverse()) for (const g of t.attributeGroups ?? []) merged.set(g.key, g);
    return [...merged.values()]
      .map((g, i) => ({ g, i }))
      .sort((a, b) => (a.g.order ?? a.i) - (b.g.order ?? b.i) || a.i - b.i)
      .map(({ g }) => g);
  }

  /** Relationship rules whose source is this type or an ancestor. */
  relationshipRulesFor(entityTypeKey: string): ApplicableRelationshipRule[] {
    const lineage = new Set(this.lineage(entityTypeKey).map((t) => t.key));
    const out: ApplicableRelationshipRule[] = [];
    for (const rel of this.list('RelationshipType')) {
      for (const rule of rel.rules ?? []) {
        if (!lineage.has(rule.source)) continue;
        out.push({
          relationshipType: rel.key,
          label: rel.label,
          rule,
          targetTypes: this.descendants(rule.target),
          targetLabel: this.find('EntityType', rule.target)?.label ?? rule.target,
        });
      }
    }
    return out;
  }

  /**
   * What a record still needs before it may enter a state: required attributes
   * (isRequired, or requiredWhen holding) and relationship minimums.
   */
  completeness(entityTypeKey: string, input: CompletenessInput, state?: string): CompletenessResult {
    const missing = [
      ...missingAttributes(this.effectiveAttributes(entityTypeKey), input, state),
      ...missingRelationships(this.relationshipRulesFor(entityTypeKey), input, state),
    ];
    return { complete: missing.length === 0, missing };
  }

  /** A function for WorkflowContext.completeness: messages for what is missing to enter a state. */
  completenessChecker(entityTypeKey: string, input: CompletenessInput): (state: string) => string[] {
    return (state) => this.completeness(entityTypeKey, input, state).missing.map((m) => m.message);
  }

  /** Concrete type of a class matching source text by key, label, code or alias (case-insensitive). */
  resolveEntityType(entityClass: string, text: string): EntityTypeDef | undefined {
    const needle = text.trim().toLowerCase();
    return this.entityTypesOfClass(entityClass).find(
      (t) =>
        !t.abstract &&
        [t.key, t.label, t.code, ...(t.aliases ?? [])].some((n) => n !== undefined && n.toLowerCase() === needle),
    );
  }

  // ---- Rules -----------------------------------------------------------------

  /** The pack's rules, compiled on first use. */
  get rules(): RuleSet {
    this.ruleSet ??= new RuleSet(new Map(this.list('Rule').map((r) => [r.key, r])));
    return this.ruleSet;
  }

  // ---- Units ---------------------------------------------------------------

  get units(): UnitCatalogue {
    this.unitCatalogue ??= new UnitCatalogue(this.list('UnitSet'));
    return this.unitCatalogue;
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

  /** Term matching source text by key, label, code or alias (case-insensitive). */
  resolveTerm(taxonomyKey: string, text: string): TaxonomyTerm | undefined {
    const needle = text.trim().toLowerCase();
    for (const { term } of this.terms(taxonomyKey).values()) {
      if ([term.key, term.label, term.code, ...(term.aliases ?? [])].some((n) => n !== undefined && n.toLowerCase() === needle)) {
        return term;
      }
    }
    return undefined;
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
