import { describe, expect, it } from 'vitest';
import { loadPackFromDirectory } from './loader.js';
import { DEMO_PACK_DIR } from './testing/fixtures.js';

const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
const BLOCK = '3f1c2a64-8a4e-4c55-9d1e-0b6f6c1d2e3f';

describe('entity type inheritance', () => {
  it('merges attributes from ancestors', () => {
    expect(pack.effectiveAttributes('tree-row').map((a) => a.key)).toEqual([
      'block',
      'installed_on',
      'installed_by',
      'cultivar',
      'tree_count',
      'spacing',
      'rootstock',
    ]);
  });

  it('inherits naming and workflow', () => {
    expect(pack.namingFor('beehive')?.key).toBe('item-tag');
    expect(pack.workflowFor('beehive')?.key).toBe('item-lifecycle');
    expect(pack.inherited('block-replant', 'documentStructure')).toBe('orchard-docs');
  });

  it('lists descendants', () => {
    expect([...pack.descendants('planted-item')].sort()).toEqual(['beehive', 'drip-zone', 'planted-item', 'tree-row']);
  });

  it('flattens taxonomy terms with lineage', () => {
    expect(pack.terms('work-area').get('planting')?.lineage).toEqual(['horticulture', 'planting']);
    expect(pack.term('work-area', 'pollination').code).toBe('POL');
  });
});

describe('attribute validation (matches database rules)', () => {
  const ok = (type: string, values: unknown) => pack.validateAttributes(type, values).valid;

  it('accepts a valid bag', () => {
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 120, spacing: { value: 1.5, unit: 'm' }, installed_on: '2026-08-01' })).toBe(true);
  });

  it('treats null and missing as not set, and accepts them on write (completeness is checked at state changes)', () => {
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 1, rootstock: null })).toBe(true);
    expect(ok('tree-row', { block: BLOCK, cultivar: null, tree_count: 1 })).toBe(true);
    expect(ok('tree-row', { block: BLOCK, tree_count: 1 })).toBe(true);
    expect(pack.completeness('tree-row', { attributes: { block: BLOCK, tree_count: 1 } }).missing.map((m) => m.key)).toEqual(['cultivar']);
  });

  it('treats an empty list as not set', () => {
    expect(ok('beehive', { block: BLOCK, tags: [] })).toBe(true);
    expect(ok('beehive', { block: BLOCK, tags: ['north', 'north'] })).toBe(false);
  });

  it('rejects unknown keys, bad types, ranges and options', () => {
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 1, colour: 'red' })).toBe(false);
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 1.5 })).toBe(false);
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 0 })).toBe(false);
    expect(ok('tree-row', { block: BLOCK, cultivar: 'plum', tree_count: 1 })).toBe(false);
    expect(ok('tree-row', { block: 'not-a-uuid', cultivar: 'copperbell', tree_count: 1 })).toBe(false);
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 1, installed_on: '01/08/2026' })).toBe(false);
  });

  it('validates quantities, with the unit optional', () => {
    expect(ok('drip-zone', { block: BLOCK, emitter_count: 4, flow_rate: { value: 2 } })).toBe(true);
    expect(ok('drip-zone', { block: BLOCK, emitter_count: 4, flow_rate: { value: 2, unit: 'gal' } })).toBe(false);
    expect(ok('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 1, spacing: { value: 50, unit: 'm' } })).toBe(false);
  });

  it('reports readable errors', () => {
    const r = pack.validateAttributes('tree-row', { block: BLOCK, cultivar: 'copperbell', tree_count: 1, colour: 'red' });
    expect(r.errors).toContainEqual({ location: '/', message: 'unknown property "colour"' });
  });

  it('exposes the JSON Schema for persistence', () => {
    const schema = pack.attributeSchema('tree-row');
    expect(schema['required']).toBeUndefined();
    expect(schema['additionalProperties']).toBe(false);
  });
});
