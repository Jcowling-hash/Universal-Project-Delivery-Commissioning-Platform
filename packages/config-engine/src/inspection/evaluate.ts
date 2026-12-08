import type { InspectionItemDef, InspectionTemplateDef } from '../types.js';

export type ItemOutcome = 'pass' | 'fail' | 'recorded' | 'missing' | 'invalid';
export type InspectionOutcome = 'pass' | 'fail' | 'incomplete';

export interface ItemResult {
  section: string;
  item: string;
  outcome: ItemOutcome;
  message?: string;
}

export interface InspectionResult {
  outcome: InspectionOutcome;
  items: ItemResult[];
  counts: Record<ItemOutcome, number>;
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

export function evaluateItem(item: InspectionItemDef, value: unknown): { outcome: ItemOutcome; message?: string } {
  const required = item.required ?? true;
  if (isBlank(value)) return required ? { outcome: 'missing' } : { outcome: 'recorded' };
  const r = item.response;
  switch (r.type) {
    case 'pass_fail':
      if (value !== 'pass' && value !== 'fail') return { outcome: 'invalid', message: 'Expected "pass" or "fail"' };
      return { outcome: value };
    case 'yes_no': {
      if (typeof value !== 'boolean') return { outcome: 'invalid', message: 'Expected true or false' };
      if (typeof r.expected === 'boolean') return { outcome: value === r.expected ? 'pass' : 'fail' };
      return { outcome: 'recorded' };
    }
    case 'number': {
      if (typeof value !== 'number' || Number.isNaN(value)) return { outcome: 'invalid', message: 'Expected a number' };
      if (r.min === undefined && r.max === undefined) return { outcome: 'recorded' };
      const ok = (r.min === undefined || value >= r.min) && (r.max === undefined || value <= r.max);
      return ok
        ? { outcome: 'pass' }
        : { outcome: 'fail', message: `Outside acceptance range ${r.min ?? '-inf'}..${r.max ?? '+inf'}${r.unit ? ` ${r.unit}` : ''}` };
    }
    case 'choice': {
      const allowed = (r.optionSet ?? []).map((o) => o.value);
      if (typeof value !== 'string' || !allowed.includes(value)) return { outcome: 'invalid', message: `Expected one of ${allowed.join(', ')}` };
      if (Array.isArray(r.expected)) return { outcome: r.expected.includes(value) ? 'pass' : 'fail' };
      return { outcome: 'recorded' };
    }
    case 'date':
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return { outcome: 'invalid', message: 'Expected an ISO date' };
      return { outcome: 'recorded' };
    case 'text':
    case 'photo':
    case 'signature':
      return { outcome: 'recorded' };
  }
}

/** Score a set of responses (item key to value) against a template. */
export function evaluateInspection(template: InspectionTemplateDef, responses: Record<string, unknown>): InspectionResult {
  const items: ItemResult[] = [];
  for (const section of template.sections) {
    for (const item of section.items) {
      const r = evaluateItem(item, responses[item.key]);
      const result: ItemResult = { section: section.key, item: item.key, outcome: r.outcome };
      if (r.message) result.message = r.message;
      items.push(result);
    }
  }
  const counts: Record<ItemOutcome, number> = { pass: 0, fail: 0, recorded: 0, missing: 0, invalid: 0 };
  for (const i of items) counts[i.outcome] += 1;
  const outcome: InspectionOutcome =
    counts.missing > 0 || counts.invalid > 0 ? 'incomplete' : counts.fail > 0 ? 'fail' : 'pass';
  return { outcome, items, counts };
}
