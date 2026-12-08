export type FilterFn = (value: string, args: string[]) => string;

function intArg(args: string[], index: number, name: string): number {
  const raw = args[index];
  if (raw === undefined || !/^\d+$/.test(raw)) throw new Error(`Filter "${name}" needs an integer argument`);
  return Number(raw);
}

/** Built-in filters. All are pure string functions. */
export const FILTERS: Readonly<Record<string, { arity: [number, number]; fn: FilterFn }>> = {
  upper: { arity: [0, 0], fn: (v) => v.toUpperCase() },
  lower: { arity: [0, 0], fn: (v) => v.toLowerCase() },
  trim: { arity: [0, 0], fn: (v) => v.trim() },
  slug: {
    arity: [0, 0],
    fn: (v) =>
      v
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, ''),
  },
  alnum: { arity: [0, 0], fn: (v) => v.replace(/[^A-Za-z0-9]/g, '') },
  truncate: { arity: [1, 1], fn: (v, a) => v.slice(0, intArg(a, 0, 'truncate')) },
  pad: {
    arity: [1, 2],
    fn: (v, a) => v.padStart(intArg(a, 0, 'pad'), a[1] && a[1].length > 0 ? a[1] : '0'),
  },
  default: { arity: [1, 1], fn: (v, a) => (v === '' ? (a[0] ?? '') : v) },
};
