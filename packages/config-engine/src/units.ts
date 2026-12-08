import type { UnitDef, UnitDimensionDef, UnitSetDef } from './types.js';

export class UnitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnitError';
  }
}

export interface ResolvedUnit {
  dimension: string;
  unit: UnitDef;
}

export interface Quantity {
  value: number;
  unit?: string;
}

/**
 * Unit catalogue built from a pack's UnitSets. Conversions are linear through
 * each dimension's base unit: base = value * factor + offset.
 */
export class UnitCatalogue {
  private readonly bySymbol = new Map<string, ResolvedUnit>();
  private readonly byAlias = new Map<string, ResolvedUnit>();
  private readonly dimensions = new Map<string, UnitDimensionDef>();

  constructor(sets: readonly UnitSetDef[]) {
    for (const set of sets) {
      for (const dim of set.dimensions) {
        this.dimensions.set(dim.key, dim);
        for (const unit of dim.units) {
          const resolved = { dimension: dim.key, unit };
          this.bySymbol.set(unit.symbol, resolved);
          for (const alias of [unit.symbol, ...(unit.aliases ?? [])]) this.byAlias.set(alias.trim().toLowerCase(), resolved);
        }
      }
    }
  }

  hasDimension(key: string): boolean {
    return this.dimensions.has(key);
  }

  dimension(key: string): UnitDimensionDef {
    const d = this.dimensions.get(key);
    if (!d) throw new UnitError(`Unknown dimension "${key}"`);
    return d;
  }

  /** Symbols of every unit in a dimension. */
  symbols(dimensionKey: string): string[] {
    return this.dimension(dimensionKey).units.map((u) => u.symbol);
  }

  /** Exact symbol lookup. */
  get(symbol: string): ResolvedUnit | undefined {
    return this.bySymbol.get(symbol);
  }

  /** Resolve source text (symbol or alias, case-insensitive) to a unit. */
  resolve(text: string): ResolvedUnit | undefined {
    return this.bySymbol.get(text) ?? this.byAlias.get(text.trim().toLowerCase());
  }

  /** Convert a value between two units of the same dimension. */
  convert(value: number, from: string, to: string): number {
    const a = this.get(from);
    const b = this.get(to);
    if (!a) throw new UnitError(`Unknown unit "${from}"`);
    if (!b) throw new UnitError(`Unknown unit "${to}"`);
    if (a.dimension !== b.dimension) {
      throw new UnitError(`Cannot convert "${from}" (${a.dimension}) to "${to}" (${b.dimension})`);
    }
    if (from === to) return value;
    const base = value * a.unit.factor + (a.unit.offset ?? 0);
    return (base - (b.unit.offset ?? 0)) / b.unit.factor;
  }

  /** Express a quantity in another unit. A quantity without a unit cannot be converted. */
  normalise(quantity: Quantity, to: string): Quantity {
    if (quantity.unit === undefined) throw new UnitError('Quantity has no unit');
    return { value: this.convert(quantity.value, quantity.unit, to), unit: to };
  }
}
