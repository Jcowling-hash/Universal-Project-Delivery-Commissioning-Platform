import { describe, expect, it } from 'vitest';
import { buildPack, loadPackFromDirectory } from './loader.js';
import { NamingError } from './naming/scheme.js';
import { EngineConfigProvider } from './provider.js';
import { PackRegistry, TenantConfigResolver } from './registry.js';
import { DEMO_PACK_DIR, rawPack } from './testing/fixtures.js';
import { UnitError } from './units.js';

const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

describe('units', () => {
  it('converts within a dimension, including offsets', () => {
    expect(pack.units.convert(2, 'ha', 'm2')).toBe(20000);
    expect(pack.units.convert(3, 'L/min', 'L/h')).toBe(180);
    expect(pack.units.convert(212, 'degF', 'degC')).toBeCloseTo(100, 9);
    expect(pack.units.convert(0, 'degC', 'degF')).toBeCloseTo(32, 9);
    expect(pack.units.normalise({ value: 5000, unit: 'm2' }, 'ha')).toEqual({ value: 0.5, unit: 'ha' });
  });

  it('refuses conversions across dimensions or without a unit', () => {
    expect(() => pack.units.convert(1, 'ha', 'm')).toThrow(UnitError);
    expect(() => pack.units.normalise({ value: 1 }, 'ha')).toThrow(UnitError);
  });

  it('resolves source text through aliases', () => {
    expect(pack.units.resolve('°C')?.unit.symbol).toBe('degC');
    expect(pack.units.resolve('LPM')?.unit.symbol).toBe('L/min');
    expect(pack.units.resolve('furlong')).toBeUndefined();
  });

  it('lets a quantity attribute accept every unit of its dimension', () => {
    expect(pack.validateAttributes('drip-zone', { block: 'b', emitter_count: 4, flow_rate: { value: 2, unit: 'L/min' } }).valid).toBe(false); // block not a uuid
    const block = '3f1c2a64-8a4e-4c55-9d1e-0b6f6c1d2e3f';
    expect(pack.validateAttributes('drip-zone', { block, emitter_count: 4, flow_rate: { value: 2, unit: 'L/min' } }).valid).toBe(true);
    expect(pack.validateAttributes('drip-zone', { block, emitter_count: 4, flow_rate: { value: 2, unit: 'ha' } }).valid).toBe(false);
  });
});

describe('attribute groups and type metadata', () => {
  it('inherits and orders groups', () => {
    expect(pack.effectiveAttributeGroups('tree-row').map((g) => g.key)).toEqual(['identity', 'details', 'planting']);
  });

  it('exposes type properties and resolves aliases', () => {
    expect(pack.get('EntityType', 'tree-row').properties).toEqual({ batchable: true, 'default-spacing-m': 3 });
    expect(pack.resolveEntityType('asset', '  planting ROW ')?.key).toBe('tree-row');
    expect(pack.resolveEntityType('asset', 'hive')?.key).toBe('beehive');
    expect(pack.resolveEntityType('asset', 'HIV')?.key).toBe('beehive');
    expect(pack.resolveEntityType('asset', 'Planted item')).toBeUndefined(); // abstract
    expect(pack.resolveTerm('work-area', 'tree planting')?.key).toBe('planting');
    expect(pack.term('work-area', 'horticulture').selectable).toBe(false);
  });
});

describe('naming modes', () => {
  const scheme = pack.naming('supplier-tag');

  it('preserves supplied names exactly, parsing them when they fit', () => {
    expect(scheme.mode).toBe('preserve');
    expect(scheme.uniqueWithin).toEqual(['project.id']);
    expect(scheme.accept('  AQ-0042 ')).toEqual({ name: 'AQ-0042', problems: [], parsed: { tokens: { 'supplier.prefix': 'AQ', number: '0042' } } });
    expect(scheme.accept('zone 7 (temp)')).toEqual({ name: 'zone 7 (temp)', problems: [], parsed: null });
    expect(scheme.accept('   ').problems).toEqual(['is empty']);
    expect(scheme.accept('X'.repeat(31)).problems).toEqual(['longer than 30 characters']);
  });

  it('validates supplied names in generate and validate modes', () => {
    expect(pack.naming('item-tag').accept('nonsense').problems).toEqual(['does not match template "{project.ref}-{area.code}-{type.code}-{seq:4}"']);
  });

  it('never generates names for preserve schemes', async () => {
    await expect(scheme.generate({}, { next: () => 1 })).rejects.toThrow(NamingError);
    const registry = new PackRegistry();
    registry.register(pack);
    const resolver = new TenantConfigResolver(registry);
    await resolver.bind({ tenantId: 't1' }, { [pack.id]: pack.version });
    const provider = new EngineConfigProvider(resolver);
    await expect(provider.formatReference({ tenantId: 't1' } as never, 'supplier-tag', { 'supplier.prefix': 'AQ' })).rejects.toThrow(/preserve mode/);
  });
});

describe('relationship types and roles', () => {
  it('applies rules on ancestors to subtypes', () => {
    const rules = pack.relationshipRulesFor('beehive');
    expect(rules.map((r) => `${r.relationshipType}:${r.rule.target}`).sort()).toEqual(['located-in:orchard-block', 'pollinates:tree-row']);
  });

  it('loads roles', () => {
    expect(pack.get('Role', 'client-rep').permissions).toEqual(['record:read', 'workflow:approve']);
  });
});

describe('cross-validation of v1.1 definitions', () => {
  const types = {
    kind: 'EntityType',
    definitions: [
      { key: 'thing', label: 'Thing', entityClass: 'asset', aliases: ['widget'] },
      { key: 'other', label: 'Other', entityClass: 'asset', aliases: ['Widget'] },
    ],
  };

  it('rejects ambiguous aliases and unknown relationship ends', () => {
    const r = buildPack(
      rawPack([
        types,
        {
          kind: 'RelationshipType',
          definitions: [
            {
              key: 'links',
              label: 'links',
              inverseLabel: 'is linked by',
              maxTargets: 'one',
              rules: [
                { source: 'thing', target: 'nowhere' },
                { source: 'thing', target: 'other', minTargets: 2 },
                { source: 'thing', target: 'other' },
              ],
            },
          ],
        },
      ]),
    );
    expect(codes(r)).toEqual(
      expect.arrayContaining(['entity_type.ambiguous_name', 'ref.unknown', 'relationship.min_exceeds_max', 'relationship.duplicate_rule']),
    );
  });

  it('checks units, dimensions and groups', () => {
    const r = buildPack(
      rawPack([
        {
          kind: 'UnitSet',
          definitions: [
            {
              key: 'u',
              label: 'U',
              dimensions: [
                { key: 'mass', label: 'Mass', baseUnit: 'g', units: [{ symbol: 'kg', label: 'kg', factor: 1000 }] },
                { key: 'span', label: 'Span', baseUnit: 'm', units: [{ symbol: 'm', label: 'm', factor: 1 }, { symbol: 'kg', label: 'dup', factor: 2 }] },
              ],
            },
          ],
        },
        {
          kind: 'EntityType',
          definitions: [
            {
              key: 'crate',
              label: 'Crate',
              entityClass: 'asset',
              attributes: [
                { key: 'weight', label: 'Weight', dataType: 'quantity', dimension: 'mass', units: ['m'] },
                { key: 'size', label: 'Size', dataType: 'quantity', dimension: 'volume' },
                { key: 'note', label: 'Note', dataType: 'text', group: 'missing' },
              ],
            },
          ],
        },
      ]),
    );
    expect(codes(r)).toEqual(
      expect.arrayContaining([
        'unit.unknown_base',
        'unit.duplicate_symbol',
        'attribute.unit_dimension',
        'ref.unknown_dimension',
        'attribute.unknown_group',
      ]),
    );
  });

  it('rejects classification with grouping terms and dimension on non-quantities', () => {
    const r = buildPack(
      rawPack([
        { kind: 'Taxonomy', definitions: [{ key: 'tx', label: 'Tx', terms: [{ key: 'grp', label: 'Group', selectable: false }] }] },
        {
          kind: 'EntityType',
          definitions: [
            { key: 'a', label: 'A', entityClass: 'asset', classifications: { tx: 'grp' } },
          ],
        },
      ]),
    );
    expect(codes(r)).toEqual(['taxonomy.not_selectable']);
    const s = buildPack(
      rawPack([
        {
          kind: 'EntityType',
          definitions: [{ key: 'b', label: 'B', entityClass: 'asset', attributes: [{ key: 'x', label: 'X', dataType: 'text', dimension: 'mass' }] }],
        },
      ]),
    );
    expect(codes(s)).toContain('schema.definition');
  });

  it('warns about role guards naming undefined roles', () => {
    const r = buildPack(
      rawPack([
        { kind: 'Role', definitions: [{ key: 'lead', label: 'Lead' }] },
        {
          kind: 'Workflow',
          definitions: [
            {
              key: 'w',
              label: 'W',
              initialState: 'a',
              states: [
                { key: 'a', label: 'A', category: 'not_started' },
                { key: 'b', label: 'B', category: 'complete', terminal: true },
              ],
              transitions: [{ key: 'go', label: 'Go', from: ['a'], to: 'b', guards: [{ type: 'role', anyOf: ['boss'] }, { type: 'complete' }] }],
            },
          ],
        },
      ]),
    );
    expect(r.pack).toBeDefined();
    expect(codes(r)).toEqual(['ref.unknown_role']);
  });
});
