import { describe, expect, it } from 'vitest';
import { buildPack, loadPackFromDirectory } from '../loader.js';
import { DEMO_PACK_DIR, rawPack } from '../testing/fixtures.js';
import { EvaluationError, ExpressionSyntaxError, evaluateExpression, parseExpression, type Value } from './expression.js';

const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
const rules = pack.rules;
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

const run = (src: string, vars: Record<string, Value> = {}) =>
  evaluateExpression(parseExpression(src), {
    lookup: (n) => {
      if (!Object.hasOwn(vars, n)) throw new EvaluationError(`Unknown name "${n}"`);
      return vars[n]!;
    },
  });

describe('expression language', () => {
  it('follows operator precedence and associativity', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('2 ^ 3 ^ 2')).toBe(512);
    expect(run('-2 ^ 2')).toBe(-4);
    expect(run('10 - 4 - 3')).toBe(3);
    expect(run('7 % 4')).toBe(3);
    expect(run('1.5e3 / .5')).toBe(3000);
  });

  it('supports logic, comparisons and strings', () => {
    expect(run('a > 1 and not (b == "x") or false', { a: 2, b: 'y' })).toBe(true);
    expect(run("'abc' < 'abd'")).toBe(true);
    expect(run('if(a >= 0, "pos", "neg")', { a: -1 })).toBe('neg');
  });

  it('has numeric functions', () => {
    expect(run('abs(-3) + max(1, 5, 2) + min(4, 2)')).toBe(10);
    expect(run('round(2.345, 2)')).toBe(2.35);
    expect(run('round(1.005, 2)')).toBe(1.01);
    expect(run('sqrt(16) + pow(2, 3) + floor(1.9) + ceil(1.1)')).toBe(15);
    expect(run('round(pi(), 4)')).toBe(3.1416);
  });

  it('treats blanks explicitly', () => {
    expect(run('isSet(a)', { a: null })).toBe(false);
    expect(run('isSet(a)', { a: '  ' })).toBe(false);
    expect(run('coalesce(a, b, 3)', { a: null, b: null })).toBe(3);
    expect(run('if(isSet(a), a * 2, 0)', { a: null })).toBe(0); // lazy: a * 2 never evaluated
    expect(() => run('a + 1', { a: null })).toThrow('"a" is not set');
  });

  it('refuses division by zero, non-finite results and type mixing', () => {
    expect(() => run('1 / (a - a)', { a: 3 })).toThrow('Division by zero');
    expect(() => run('10 ^ 400')).toThrow('not a finite number');
    expect(() => run('"a" + 1')).toThrow('must be a number');
    expect(() => run('1 and true')).toThrow('must be true or false');
    expect(() => run('sqrt(-1)')).toThrow('negative');
  });

  it('reports syntax errors with positions', () => {
    expect(() => parseExpression('1 +')).toThrow(ExpressionSyntaxError);
    expect(() => parseExpression('a $ b')).toThrow('Unexpected character "$" at position 2');
    expect(() => parseExpression('(1 + 2')).toThrow('Expected ")"');
    expect(() => parseExpression('1 2')).toThrow('Unexpected token');
  });

  it('cannot reach the host language', () => {
    expect(() => run('constructor')).toThrow('Unknown name');
    expect(() => parseExpression('a.b')).toThrow(ExpressionSyntaxError);
    expect(() => run('eval("1")')).toThrow('Unknown function');
    expect(() => run('constructor(1)')).toThrow('Unknown function');
    expect(() => run('toString()')).toThrow('Unknown function');
    expect(rules.evaluate('season-water', { emitters: 1, flow_per_emitter: 1, hours: 1, constructor: 1 })).toMatchObject({ status: 'invalid' });
    const sneaky = buildPack(rawPack([{ kind: 'Rule', definitions: [{ key: 'a', label: 'A', inputs: [], expression: 'constructor + hasOwnProperty(1)' }] }]));
    expect(codes(sneaky)).toEqual(['rule.unknown_name', 'rule.unknown_function']);
  });
});

describe('rules (demo pack)', () => {
  it('calculates with precision and records what it used', () => {
    const r = rules.evaluate('season-water', { emitters: 400, flow_per_emitter: 2, hours: 120 });
    expect(r).toMatchObject({ status: 'ok', value: 103.7, parameters: { losses: 0.08 } });
    expect(r.inputs).toEqual({ emitters: 400, flow_per_emitter: 2, hours: 120 });
  });

  it('classifies into bands through called rules', () => {
    const check = (target: number | null, measured: number | null) => rules.evaluate('drip-flow-check', { target_flow: target, measured_flow: measured });
    expect(check(100, 104)).toMatchObject({ status: 'ok', outcome: 'pass', locals: { deviation: 4 } });
    expect(check(100, 92)).toMatchObject({ outcome: 'warn' });
    expect(check(100, 111)).toMatchObject({ outcome: 'fail' });
    expect(check(null, 100)).toMatchObject({ status: 'guarded', outcome: 'not_measured' });
    expect(check(0, 5)).toMatchObject({ status: 'ok', outcome: 'not_measured' }); // called rule guarded on zero target
  });

  it('lets a project tighten but not loosen limits', () => {
    expect(rules.evaluate('drip-flow-check', { target_flow: 100, measured_flow: 104 }, { parameters: { warn_limit: 3 } })).toMatchObject({ outcome: 'warn' });
    const loosened = rules.evaluate('drip-flow-check', { target_flow: 100, measured_flow: 104 }, { parameters: { fail_limit: 20 } });
    expect(loosened).toMatchObject({ status: 'invalid', messages: ['Parameter "fail_limit" may only be lowered from 10'] });
    expect(rules.checkOverrides('season-water', { losses: 0.2 })).toEqual([]);
    expect(rules.checkOverrides('rows-complete', { nope: 1 })).toEqual(['Rule "rows-complete" has no parameter "nope"']);
  });

  it('validates inputs', () => {
    expect(rules.evaluate('season-water', { emitters: 0, flow_per_emitter: '2', hours: 1, extra: 1 })).toMatchObject({
      status: 'invalid',
      messages: ['Unknown input "extra"', 'Emitters must be at least 1', 'Flow per emitter must be a number'],
    });
    expect(rules.evaluate('rows-complete', { planted: 3 })).toMatchObject({ status: 'invalid', messages: ['Rows planned is required'] });
    expect(rules.evaluate('rows-complete', { planted: 3, planned: 3 })).toMatchObject({ status: 'ok', outcome: 'complete' });
  });
});

describe('rule validation', () => {
  const build = (defs: unknown[]) => buildPack(rawPack([{ kind: 'Rule', definitions: defs }]));
  const base = { inputs: [{ key: 'x', label: 'X', type: 'number' }] };

  it('accepts the demo rules', () => {
    expect(rules.has('drip-flow-check')).toBe(true);
  });

  it('rejects unknown names, functions, rule calls and outcomes', () => {
    const r = build([
      { key: 'a', label: 'A', ...base, expression: 'x + y + nope(x) + call("missing", x) + call("b", x, x)' },
      { key: 'b', label: 'B', ...base, outcomes: ['ok'], bands: [{ when: 'x > 1', outcome: 'big' }], otherwise: 'ok' },
      { key: 'c', label: 'C', ...base, let: [{ key: 'y', expression: 'z * 2' }, { key: 'z', expression: 'x' }], expression: 'y' },
    ]);
    expect(codes(r)).toEqual(
      expect.arrayContaining(['rule.unknown_name', 'rule.unknown_function', 'ref.unknown', 'rule.call_arity', 'rule.unknown_outcome']),
    );
    expect(r.issues.filter((i) => i.definition === 'Rule:c').map((i) => i.message)).toEqual(['let y: unknown name "z"']);
  });

  it('rejects syntax errors, reserved names, call cycles and bad overrides', () => {
    const r = build([
      { key: 'a', label: 'A', ...base, expression: 'call("b", x)' },
      { key: 'b', label: 'B', ...base, expression: 'call("a", x)' },
      { key: 'c', label: 'C', inputs: [{ key: 'abs', label: 'Abs', type: 'number' }], expression: '(abs' },
      { key: 'd', label: 'D', ...base, parameters: [{ key: 'm', label: 'M', value: 'x', override: 'decrease' }], expression: 'x' },
    ]);
    expect(codes(r)).toEqual(expect.arrayContaining(['rule.cycle', 'rule.syntax', 'rule.reserved_name', 'rule.override_type']));
  });

  it('requires exactly one of expression or bands', () => {
    expect(codes(build([{ key: 'a', label: 'A', ...base }]))).toContain('schema.definition');
    expect(codes(build([{ key: 'a', label: 'A', ...base, expression: 'x', bands: [{ when: 'x > 1', outcome: 'y' }], otherwise: 'n' }]))).toContain(
      'schema.definition',
    );
  });
});
