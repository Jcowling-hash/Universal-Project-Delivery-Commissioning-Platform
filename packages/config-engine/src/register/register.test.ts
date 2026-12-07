import { describe, expect, it } from 'vitest';
import { projectRegister } from './project.js';
import { loadPackFromDirectory } from '../loader.js';
import { DEMO_PACK_DIR } from '../testing/fixtures.js';

const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;

const records = [
  { name: 'FHO-OE001-POL-HIV-0002', type: 'beehive', state: 'installed', attributes: { colony_strength: 'strong' } },
  { name: 'FHO-OE001-POL-HIV-0001', type: 'beehive', state: 'accepted', attributes: { colony_strength: 'weak' } },
  { name: 'FHO-OE001-POL-HIV-0003', type: 'beehive', state: 'removed', attributes: {} },
  { name: 'FHO-OE001-PLT-ROW-0001', type: 'tree-row', state: 'planned', attributes: { cultivar: 'copperbell', tree_count: 80 } },
];

describe('register projection', () => {
  it('filters by type and conditions, maps columns and sorts', () => {
    const def = pack.get('Register', 'hive-register');
    const view = projectRegister(def, records, { entityTypeKeys: pack.descendants('beehive') });
    expect(view.rows).toEqual([
      { tag: 'FHO-OE001-POL-HIV-0001', strength: 'weak', state: 'accepted' },
      { tag: 'FHO-OE001-POL-HIV-0002', strength: 'strong', state: 'installed' },
    ]);
  });

  it('groups rows', () => {
    const def = pack.get('Register', 'inspection-register');
    const view = projectRegister(def, [
      { name: 'A/INS01', outcome: 'pass', attributes: { template: 'hive-health' } },
      { name: 'B/INS01', outcome: 'fail', attributes: { template: 'row-planting' } },
      { name: 'C/INS01', outcome: 'pass', attributes: { template: 'hive-health' } },
    ]);
    expect(view.rows.map((r) => r['ref'])).toEqual(['C/INS01', 'B/INS01', 'A/INS01']);
    expect(view.groups?.map((g) => [g.value, g.rows.length])).toEqual([
      ['pass', 2],
      ['fail', 1],
    ]);
  });
});
