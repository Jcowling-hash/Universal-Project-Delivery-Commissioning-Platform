import type { Condition } from './types.js';
import { getPath } from './paths.js';

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

function compare(a: unknown, b: unknown): number | undefined {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return undefined;
}

/** Evaluate one declarative condition against a context object. */
export function evaluateCondition(condition: Condition, context: unknown): boolean {
  const actual = getPath(context, condition.path);
  const expected = condition.value;
  switch (condition.op) {
    case 'exists':
      return !isEmpty(actual);
    case 'notExists':
      return isEmpty(actual);
    case 'equals':
      return actual === expected;
    case 'notEquals':
      return actual !== expected;
    case 'in':
      return Array.isArray(expected) && expected.includes(actual);
    case 'notIn':
      return Array.isArray(expected) && !expected.includes(actual);
    case 'contains':
      if (Array.isArray(actual)) return actual.includes(expected);
      if (typeof actual === 'string' && typeof expected === 'string') return actual.includes(expected);
      return false;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const c = compare(actual, expected);
      if (c === undefined) return false;
      if (condition.op === 'gt') return c > 0;
      if (condition.op === 'gte') return c >= 0;
      if (condition.op === 'lt') return c < 0;
      return c <= 0;
    }
  }
}

export function evaluateAll(conditions: readonly Condition[] | undefined, context: unknown): boolean {
  return (conditions ?? []).every((c) => evaluateCondition(c, context));
}
