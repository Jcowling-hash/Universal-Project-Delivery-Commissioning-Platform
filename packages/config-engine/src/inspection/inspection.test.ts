import { describe, expect, it } from 'vitest';
import { evaluateInspection } from './evaluate.js';
import { loadPackFromDirectory } from '../loader.js';
import { DEMO_PACK_DIR } from '../testing/fixtures.js';

const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
const hive = pack.get('InspectionTemplate', 'hive-health');

describe('inspection scoring', () => {
  it('passes when every item meets acceptance criteria', () => {
    const r = evaluateInspection(hive, { brood_pattern: 'patchy', queen_seen: true, frames_covered: 8, inspector_signature: 'sig' });
    expect(r.outcome).toBe('pass');
    expect(r.counts).toMatchObject({ pass: 3, recorded: 2, fail: 0 });
  });

  it('fails on a failed item', () => {
    const r = evaluateInspection(hive, { brood_pattern: 'poor', queen_seen: true, frames_covered: 4, inspector_signature: 'sig' });
    expect(r.outcome).toBe('fail');
    expect(r.items.filter((i) => i.outcome === 'fail').map((i) => i.item)).toEqual(['brood_pattern', 'frames_covered']);
  });

  it('is incomplete when required items are missing or invalid', () => {
    const r = evaluateInspection(hive, { brood_pattern: 'excellent', queen_seen: true });
    expect(r.outcome).toBe('incomplete');
    expect(r.counts.invalid).toBe(1);
    expect(r.counts.missing).toBe(2);
  });

  it('checks numeric ranges with units', () => {
    const rows = pack.get('InspectionTemplate', 'row-planting');
    const r = evaluateInspection(rows, { trees_planted: 50, graft_union_height: 3, stakes_secure: 'pass', emitter_each_tree: true });
    expect(r.items.find((i) => i.item === 'graft_union_height')).toMatchObject({ outcome: 'fail', message: 'Outside acceptance range 5..15 cm' });
  });
});
