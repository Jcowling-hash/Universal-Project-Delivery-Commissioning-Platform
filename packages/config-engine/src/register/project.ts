import { evaluateAll } from '../conditions.js';
import { getPath } from '../paths.js';
import type { RegisterColumnDef, RegisterDef } from '../types.js';

export interface RegisterView {
  register: string;
  columns: RegisterColumnDef[];
  rows: Record<string, unknown>[];
  groups?: { value: unknown; rows: Record<string, unknown>[] }[];
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return 1;
  if (b === undefined || b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

/**
 * Apply a register definition to in-memory records. Persistence layers should
 * translate the same definition into a query; this is the reference behaviour.
 * `entityTypeKeys`, when given, is the expanded set of allowed type keys (including descendants).
 */
export function projectRegister(
  def: RegisterDef,
  records: readonly Record<string, unknown>[],
  options: { entityTypeKeys?: ReadonlySet<string>; typePath?: string } = {},
): RegisterView {
  const typePath = options.typePath ?? 'type';
  const filtered = records.filter((r) => {
    if (options.entityTypeKeys && !options.entityTypeKeys.has(String(getPath(r, typePath)))) return false;
    return evaluateAll(def.filter, r);
  });
  const rows = filtered.map((r) => Object.fromEntries(def.columns.map((c) => [c.key, getPath(r, c.source)])));
  const sort = def.sort ?? [];
  rows.sort((a, b) => {
    for (const s of sort) {
      const c = compareValues(a[s.column], b[s.column]);
      if (c !== 0) return s.direction === 'desc' ? -c : c;
    }
    return 0;
  });
  const view: RegisterView = { register: def.key, columns: def.columns, rows };
  if (def.groupBy) {
    const groups = new Map<unknown, Record<string, unknown>[]>();
    for (const row of rows) {
      const v = row[def.groupBy];
      if (!groups.has(v)) groups.set(v, []);
      groups.get(v)!.push(row);
    }
    view.groups = [...groups.entries()].map(([value, groupRows]) => ({ value, rows: groupRows }));
  }
  return view;
}
