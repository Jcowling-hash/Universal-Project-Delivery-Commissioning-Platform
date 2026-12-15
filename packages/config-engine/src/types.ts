/**
 * Type definitions mirroring the JSON Schemas in ../schemas.
 * The schemas are the source of truth; keep these in step with them.
 */

export type Key = string;
export type Path = string;

export const DEFINITION_KINDS = [
  'EntityType',
  'Taxonomy',
  'NamingScheme',
  'Workflow',
  'InspectionTemplate',
  'Register',
  'DocumentStructure',
  'RelationshipType',
  'Role',
  'UnitSet',
  'Rule',
] as const;
export type DefinitionKind = (typeof DEFINITION_KINDS)[number];

export interface PackManifest {
  id: string;
  version: string;
  name: string;
  description?: string;
  /** Semver range of engine versions the pack supports. */
  engine: string;
  /** Document files relative to the manifest. */
  documents: string[];
  metadata?: Record<string, unknown>;
}

export interface ConfigDocument {
  kind: DefinitionKind;
  definitions: unknown[];
}

export type AttributeDataType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'option'
  | 'reference'
  | 'quantity'
  | 'json';

export interface OptionDef {
  value: string;
  label: string;
  deprecated?: boolean;
}

export interface AttributeDefinition {
  key: Key;
  label: string;
  description?: string;
  dataType: AttributeDataType;
  isRequired?: boolean;
  isMulti?: boolean;
  optionSet?: OptionDef[];
  referenceTo?: string;
  units?: string[];
  /** Required for completeness while all conditions hold. */
  requiredWhen?: Condition[];
  group?: Key;
  order?: number;
  /** Quantity only: dimension declared in a UnitSet. */
  dimension?: Key;
  /** Quantity only: unit values are normalised to. */
  canonicalUnit?: string;
  validation?: {
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
  };
  default?: unknown;
}

export type ConditionOp =
  | 'exists'
  | 'notExists'
  | 'equals'
  | 'notEquals'
  | 'in'
  | 'notIn'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains';

export interface Condition {
  path: Path;
  op: ConditionOp;
  value?: unknown;
}

/** Type-level metadata: scalar values keyed by property key. */
export type PropertyBag = Record<Key, string | number | boolean>;

export interface AttributeGroupDef {
  key: Key;
  label: string;
  order?: number;
}

export interface EntityTypeDef {
  key: Key;
  label: string;
  description?: string;
  entityClass: string;
  code?: string;
  aliases?: string[];
  properties?: PropertyBag;
  attributeGroups?: AttributeGroupDef[];
  parent?: Key;
  abstract?: boolean;
  classifications?: Record<Key, Key>;
  taxonomies?: Record<Key, '*' | Key[]>;
  attributes?: AttributeDefinition[];
  naming?: Key;
  workflow?: Key;
  inspections?: Key[];
  allowedChildren?: Key[];
  registers?: Key[];
  documentStructure?: Key;
  phases?: { key: Key; label: string; description?: string }[];
}

export interface TaxonomyTerm {
  key: Key;
  label: string;
  code?: string;
  description?: string;
  deprecated?: boolean;
  children?: TaxonomyTerm[];
  aliases?: string[];
  /** false for grouping terms records may not be classified with. Default true. */
  selectable?: boolean;
  properties?: PropertyBag;
}

export interface TaxonomyDef {
  key: Key;
  label: string;
  description?: string;
  terms: TaxonomyTerm[];
}

export interface NamingSchemeDef {
  key: Key;
  label: string;
  description?: string;
  template: string;
  tokens?: Record<Path, { pattern?: string; required?: boolean }>;
  sequence?: { scope?: Path[]; start?: number };
  maxLength?: number;
  /** generate (default): rendered by the platform. validate: supplied, must match. preserve: supplied, kept exactly. */
  mode?: NamingMode;
  /** Context paths scoping uniqueness; empty means tenant-wide. */
  uniqueWithin?: Path[];
}

export type NamingMode = 'generate' | 'validate' | 'preserve';

export type StateCategory = 'not_started' | 'in_progress' | 'on_hold' | 'complete' | 'cancelled';

export interface WorkflowStateDef {
  key: Key;
  label: string;
  description?: string;
  category: StateCategory;
  terminal?: boolean;
}

export type GuardDef =
  | { type: 'role'; anyOf: string[]; message?: string }
  | { type: 'condition'; condition: Condition; message?: string }
  | { type: 'complete'; message?: string }
  | { type: 'distinctActor'; path: Path; message?: string };

export interface WorkflowTransitionDef {
  key: Key;
  label: string;
  from: '*' | Key[];
  to: Key;
  requiresComment?: boolean;
  guards?: GuardDef[];
}

export interface WorkflowDef {
  key: Key;
  label: string;
  description?: string;
  initialState: Key;
  states: WorkflowStateDef[];
  transitions: WorkflowTransitionDef[];
}

export type InspectionResponseType =
  | 'pass_fail'
  | 'yes_no'
  | 'number'
  | 'text'
  | 'choice'
  | 'date'
  | 'photo'
  | 'signature';

export interface InspectionItemDef {
  key: Key;
  prompt: string;
  guidance?: string;
  required?: boolean;
  response: {
    type: InspectionResponseType;
    expected?: boolean | string[];
    optionSet?: OptionDef[];
    unit?: string;
    min?: number;
    max?: number;
  };
}

export interface InspectionTemplateDef {
  key: Key;
  label: string;
  description?: string;
  workflow?: Key;
  sections: { key: Key; label: string; items: InspectionItemDef[] }[];
}

export interface RegisterColumnDef {
  key: Key;
  label: string;
  source: Path;
  dataType?: AttributeDataType;
  width?: number;
}

export interface RegisterDef {
  key: Key;
  label: string;
  description?: string;
  entityClass: string;
  entityTypes?: Key[];
  filter?: Condition[];
  columns: RegisterColumnDef[];
  sort?: { column: Key; direction?: 'asc' | 'desc' }[];
  groupBy?: Key;
}

export interface DocumentNodeDef {
  key: Key;
  label: string;
  type: 'library' | 'folder' | 'list';
  description?: string;
  metadata?: AttributeDefinition[];
  children?: DocumentNodeDef[];
}

export interface DocumentSiteDef {
  /** Site title template (naming grammar). */
  title: string;
  /** Site URL segment template; the rendered text is slugified. */
  slug: string;
  description?: string;
  /** collaboration (default) or publishing. */
  template?: 'collaboration' | 'publishing';
  locale?: string;
}

export interface DocumentStructureDef {
  key: Key;
  label: string;
  description?: string;
  /** How the workspace site is created when this structure is provisioned. */
  site?: DocumentSiteDef;
  nodes: DocumentNodeDef[];
}

export interface RelationshipRuleDef {
  source: Key;
  target: Key;
  minTargets?: number;
  requiredWhen?: Condition[];
}

export interface RelationshipTypeDef {
  key: Key;
  label: string;
  inverseLabel: string;
  description?: string;
  category?: Key;
  maxTargets?: 'one' | 'many';
  maxSources?: 'one' | 'many';
  acyclic?: boolean;
  attributes?: AttributeDefinition[];
  rules?: RelationshipRuleDef[];
}

export type RoleScope = 'tenant' | 'business' | 'project';

export interface RoleDef {
  key: Key;
  label: string;
  description?: string;
  permissions?: string[];
  scopes?: RoleScope[];
}

export interface UnitDef {
  symbol: string;
  label: string;
  /** base = value * factor + offset */
  factor: number;
  offset?: number;
  aliases?: string[];
}

export interface UnitDimensionDef {
  key: Key;
  label: string;
  baseUnit: string;
  units: UnitDef[];
}

export interface UnitSetDef {
  key: Key;
  label: string;
  description?: string;
  dimensions: UnitDimensionDef[];
}

export type RuleValueType = 'number' | 'text' | 'boolean';

export interface RuleInputDef {
  key: string;
  label: string;
  type: RuleValueType;
  unit?: string;
  /** Default true. */
  required?: boolean;
  min?: number;
  max?: number;
  nonZero?: boolean;
}

export type RuleParameterOverride = 'none' | 'any' | 'decrease' | 'increase';

export interface RuleParameterDef {
  key: string;
  label: string;
  value: number | string | boolean;
  unit?: string;
  /** Whether a project may change the value. Default none. */
  override?: RuleParameterOverride;
}

export interface RuleDef {
  key: Key;
  label: string;
  description?: string;
  basis?: string;
  inputs: RuleInputDef[];
  parameters?: RuleParameterDef[];
  let?: { key: string; expression: string }[];
  guards?: { when: string; outcome: string; message?: string }[];
  expression?: string;
  bands?: { when: string; outcome: string }[];
  otherwise?: string;
  outcomes?: string[];
  output?: { type: RuleValueType; unit?: string; precision?: number };
}

export interface DefinitionByKind {
  EntityType: EntityTypeDef;
  Taxonomy: TaxonomyDef;
  NamingScheme: NamingSchemeDef;
  Workflow: WorkflowDef;
  InspectionTemplate: InspectionTemplateDef;
  Register: RegisterDef;
  DocumentStructure: DocumentStructureDef;
  RelationshipType: RelationshipTypeDef;
  Role: RoleDef;
  UnitSet: UnitSetDef;
  Rule: RuleDef;
}
