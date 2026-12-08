import { describe, expect, it } from 'vitest';
import { analyseWorkflow, WorkflowMachine } from './machine.js';
import { loadPackFromDirectory } from '../loader.js';
import { DEMO_PACK_DIR } from '../testing/fixtures.js';
import type { WorkflowDef } from '../types.js';

const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;

describe('workflow machine (demo item lifecycle)', () => {
  const m = pack.workflow('item-lifecycle');

  it('starts in the initial state', () => {
    expect(m.initialState.key).toBe('planned');
  });

  const done = () => [] as string[];

  it('lists options with guard results', () => {
    const opts = m.options('installed', { record: { inspection_outcome: 'fail' }, completeness: done });
    const verify = opts.find((o) => o.transition.key === 'verify')!;
    expect(verify.allowed).toBe(false);
    expect(verify.failures.map((f) => f.message)).toEqual(['A passing inspection is required']);
    expect(opts.map((o) => o.transition.key)).toContain('remove'); // from "*"
  });

  it('applies guarded transitions', () => {
    expect(m.apply('installed', 'verify', { record: { inspection_outcome: 'pass' }, completeness: done })).toMatchObject({ ok: true, to: 'verified' });
    expect(m.apply('verified', 'accept', { actor: { id: 'p2', roles: ['visitor'] }, completeness: done })).toMatchObject({ ok: false });
    expect(m.apply('verified', 'accept', { actor: { id: 'p2', roles: ['client-rep'] }, completeness: done })).toMatchObject({
      ok: true,
      to: 'accepted',
      terminal: true,
    });
  });

  it('fails closed when a complete guard has no checker', () => {
    expect(m.apply('planned', 'install', {})).toMatchObject({ ok: false, reasons: ['Completeness could not be checked'] });
  });

  it('checks completeness for the state being entered', () => {
    const record = { attributes: { block: '3f1c2a64-8a4e-4c55-9d1e-0b6f6c1d2e3f' }, relationships: [] };
    const blocked = m.apply('planned', 'install', { completeness: pack.completenessChecker('tree-row', record) });
    expect(blocked).toMatchObject({ ok: false });
    const reasons = (blocked as { reasons: string[] }).reasons[0]!;
    expect(reasons).toContain('Installed on is required');
    expect(reasons).toContain('Cultivar is required');
    expect(reasons).toContain('Needs at least 1 "is located in" Orchard block (has 0)');
    expect(reasons).not.toContain('Rootstock'); // only required from "verified"

    const full = {
      attributes: { block: 'b', installed_on: '2026-08-01', cultivar: 'copperbell', tree_count: 10 },
      relationships: [{ type: 'located-in', targetType: 'orchard-block' }],
    };
    expect(m.apply('planned', 'install', { completeness: pack.completenessChecker('tree-row', full) })).toMatchObject({ ok: true });
    const verify = m.apply('installed', 'verify', {
      record: { inspection_outcome: 'pass' },
      completeness: pack.completenessChecker('tree-row', full),
    });
    expect(verify).toMatchObject({ ok: false, reasons: ['Incomplete: Rootstock is required'] });
  });

  it('separates duties with distinctActor guards', () => {
    const record = { attributes: { installed_by: 'p1' } };
    const ctx = (id: string) => ({ actor: { id, roles: ['estate-manager'] }, record, completeness: done });
    expect(m.apply('verified', 'accept', ctx('p1'))).toMatchObject({ ok: false, reasons: ['The installer cannot accept their own work'] });
    expect(m.apply('verified', 'accept', ctx('p2'))).toMatchObject({ ok: true });
    expect(m.apply('verified', 'accept', { actor: { roles: ['estate-manager'] }, record, completeness: done })).toMatchObject({ ok: false });
  });

  it('requires comments where configured', () => {
    expect(m.apply('verified', 'reject', {})).toMatchObject({ ok: false, reasons: ['A comment is required for this transition'] });
    expect(m.apply('verified', 'reject', {}, { comment: 'Stakes loose' })).toMatchObject({ ok: true, to: 'installed' });
  });

  it('refuses unavailable transitions and nothing leaves terminal states', () => {
    expect(m.apply('planned', 'accept')).toMatchObject({ ok: false });
    expect(m.transitionsFrom('accepted')).toEqual([]);
    expect(m.apply('nowhere', 'install')).toMatchObject({ ok: false, reasons: ['Unknown state "nowhere"'] });
  });
});

describe('workflow analysis', () => {
  const base: WorkflowDef = {
    key: 'w',
    label: 'W',
    initialState: 'a',
    states: [
      { key: 'a', label: 'A', category: 'not_started' },
      { key: 'b', label: 'B', category: 'in_progress' },
      { key: 'orphan', label: 'Orphan', category: 'on_hold' },
      { key: 'done', label: 'Done', category: 'complete', terminal: true },
    ],
    transitions: [
      { key: 'go', label: 'Go', from: ['a'], to: 'b' },
      { key: 'finish', label: 'Finish', from: ['b'], to: 'done' },
    ],
  };

  it('warns about unreachable and dead-end states', () => {
    const codes = analyseWorkflow(base).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['workflow.unreachable_state', 'workflow.dead_end']));
  });

  it('errors on exits from terminal states and unknown initial states', () => {
    const bad = { ...base, initialState: 'zzz', transitions: [...base.transitions, { key: 'back', label: 'Back', from: ['done'], to: 'a' }] };
    expect(analyseWorkflow(bad).map((i) => i.code)).toContain('workflow.unknown_initial');
    const exit = { ...base, transitions: [...base.transitions, { key: 'back', label: 'Back', from: ['done'], to: 'a' }] };
    expect(analyseWorkflow(exit).map((i) => i.code)).toContain('workflow.terminal_has_exit');
  });

  it('demo workflows are clean', () => {
    for (const w of pack.list('Workflow')) expect(analyseWorkflow(w)).toEqual([]);
    expect(new WorkflowMachine(pack.get('Workflow', 'project-lifecycle')).available('proposed', { actor: { roles: ['estate-manager'] } }).map((t) => t.key)).toEqual(['approve', 'withdraw']);
  });
});
