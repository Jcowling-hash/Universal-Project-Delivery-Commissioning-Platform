import { evaluateAll } from './conditions.js';
import type { AttributeDefinition, Condition, RelationshipRuleDef } from './types.js';

/**
 * Completeness is checked when a record changes state, not on every write.
 * Writes validate shape only, so partial data (for example an import) can be
 * stored and completed later. Workflow "complete" guards call this check with
 * the state being entered.
 */

/** An outgoing relationship of the record, by relationship type and target entity type. */
export interface OutgoingEdge {
  type: string;
  targetType: string;
}

export interface CompletenessInput {
  /** Attribute bag of the record. */
  attributes?: Readonly<Record<string, unknown>>;
  /** Outgoing relationships, used by relationship rules with minTargets. */
  relationships?: readonly OutgoingEdge[];
  /** Any further record fields that requiredWhen conditions may read as "record.<path>". */
  record?: unknown;
}

export interface MissingItem {
  kind: 'attribute' | 'relationship';
  key: string;
  message: string;
}

export interface CompletenessResult {
  complete: boolean;
  missing: MissingItem[];
}

/** Not set: missing, null, blank text or an empty list. Stricter than write-time "not set" on purpose. */
export function isUnset(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** The object conditions are evaluated against: { state, attributes, record }. */
export function completenessContext(input: CompletenessInput, state: string | undefined): Record<string, unknown> {
  return { state, attributes: input.attributes ?? {}, record: input.record ?? {} };
}

function applies(always: boolean | undefined, when: readonly Condition[] | undefined, context: unknown): boolean {
  if (always) return true;
  return when !== undefined && when.length > 0 && evaluateAll(when, context);
}

export function missingAttributes(
  attributes: readonly AttributeDefinition[],
  input: CompletenessInput,
  state: string | undefined,
): MissingItem[] {
  const context = completenessContext(input, state);
  const values = input.attributes ?? {};
  return attributes
    .filter((a) => applies(a.isRequired, a.requiredWhen, context) && isUnset(values[a.key]))
    .map((a) => ({ kind: 'attribute' as const, key: a.key, message: `${a.label} is required` }));
}

/** A relationship rule that applies to the record's type, with the target types it accepts (descendants included). */
export interface ApplicableRelationshipRule {
  relationshipType: string;
  label: string;
  rule: RelationshipRuleDef;
  targetTypes: ReadonlySet<string>;
  targetLabel: string;
}

export function missingRelationships(
  rules: readonly ApplicableRelationshipRule[],
  input: CompletenessInput,
  state: string | undefined,
): MissingItem[] {
  const context = completenessContext(input, state);
  const edges = input.relationships ?? [];
  const out: MissingItem[] = [];
  for (const r of rules) {
    const min = r.rule.minTargets ?? 0;
    if (min === 0) continue;
    if (r.rule.requiredWhen && !evaluateAll(r.rule.requiredWhen, context)) continue;
    const count = edges.filter((e) => e.type === r.relationshipType && r.targetTypes.has(e.targetType)).length;
    if (count < min) {
      out.push({
        kind: 'relationship',
        key: `${r.relationshipType}:${r.rule.target}`,
        message: `Needs at least ${min} "${r.label}" ${r.targetLabel} (has ${count})`,
      });
    }
  }
  return out;
}
