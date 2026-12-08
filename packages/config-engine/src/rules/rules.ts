import type { RuleDef, RuleInputDef, RuleValueType } from '../types.js';
import { EvaluationError, FUNCTIONS, evaluateExpression, isFunctionName, parseExpression, references, type Node, type Value } from './expression.js';

/**
 * Configured rules: calculations (an expression giving a value) and
 * classifications (ordered bands giving an outcome), with input checks,
 * guards for blank or invalid inputs, parameters a project may adjust within
 * limits, and a full record of what was evaluated.
 */

export type RuleStatus = 'ok' | 'guarded' | 'invalid' | 'error';

export interface RuleResult {
  rule: string;
  status: RuleStatus;
  /** ok: the computed value (calculations) or the outcome (classifications). */
  value?: Value;
  /** Classifications and guards: the outcome key. */
  outcome?: string;
  messages: string[];
  /** Inputs as evaluated, missing optional inputs as null. */
  inputs: Record<string, Value>;
  /** Parameters as evaluated, after project overrides. */
  parameters: Record<string, Value>;
  /** Intermediate "let" values. */
  locals: Record<string, Value>;
}

export interface EvaluateOptions {
  /** Project-level parameter values. Each must be allowed by the parameter's override policy. */
  parameters?: Readonly<Record<string, unknown>>;
}

export class RuleNotFoundError extends Error {
  constructor(key: string) {
    super(`Unknown rule "${key}"`);
    this.name = 'RuleNotFoundError';
  }
}

interface CompiledRule {
  def: RuleDef;
  lets: { key: string; node: Node }[];
  guards: { when: Node; outcome: string; message?: string }[];
  expression?: Node;
  bands?: { when: Node; outcome: string }[];
}

const MAX_DEPTH = 32;

function typeOf(v: unknown): RuleValueType | 'null' | 'other' {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return Number.isFinite(v) ? 'number' : 'other';
  if (typeof v === 'string') return 'text';
  if (typeof v === 'boolean') return 'boolean';
  return 'other';
}

function compile(def: RuleDef): CompiledRule {
  const c: CompiledRule = {
    def,
    lets: (def.let ?? []).map((l) => ({ key: l.key, node: parseExpression(l.expression) })),
    guards: (def.guards ?? []).map((g) => {
      const out: { when: Node; outcome: string; message?: string } = { when: parseExpression(g.when), outcome: g.outcome };
      if (g.message !== undefined) out.message = g.message;
      return out;
    }),
  };
  if (def.expression !== undefined) c.expression = parseExpression(def.expression);
  if (def.bands) c.bands = def.bands.map((b) => ({ when: parseExpression(b.when), outcome: b.outcome }));
  return c;
}

/** Problems with one input value; empty when acceptable. */
function checkInput(input: RuleInputDef, value: Value): string[] {
  const t = typeOf(value);
  if (t === 'null') return input.required === false ? [] : [`${input.label} is required`];
  if (t !== input.type) return [`${input.label} must be ${input.type === 'text' ? 'text' : `a ${input.type}`}`];
  const problems: string[] = [];
  if (typeof value === 'number') {
    if (input.min !== undefined && value < input.min) problems.push(`${input.label} must be at least ${input.min}`);
    if (input.max !== undefined && value > input.max) problems.push(`${input.label} must be at most ${input.max}`);
    if (input.nonZero && value === 0) problems.push(`${input.label} must not be zero`);
  }
  return problems;
}

export class RuleSet {
  private readonly compiled = new Map<string, CompiledRule>();

  constructor(private readonly definitions: ReadonlyMap<string, RuleDef>) {}

  has(key: string): boolean {
    return this.definitions.has(key);
  }

  definition(key: string): RuleDef {
    const def = this.definitions.get(key);
    if (!def) throw new RuleNotFoundError(key);
    return def;
  }

  private get(key: string): CompiledRule {
    let c = this.compiled.get(key);
    if (!c) {
      c = compile(this.definition(key));
      this.compiled.set(key, c);
    }
    return c;
  }

  /** Problems with project parameter overrides for a rule; empty when all are allowed. */
  checkOverrides(key: string, overrides: Readonly<Record<string, unknown>>): string[] {
    const def = this.definition(key);
    const problems: string[] = [];
    for (const [name, value] of Object.entries(overrides)) {
      const p = def.parameters?.find((x) => x.key === name);
      if (!p) {
        problems.push(`Rule "${key}" has no parameter "${name}"`);
        continue;
      }
      const policy = p.override ?? 'none';
      if (typeOf(value) !== typeOf(p.value)) {
        problems.push(`Parameter "${name}" must be ${typeOf(p.value)}`);
        continue;
      }
      if (policy === 'none' && value !== p.value) problems.push(`Parameter "${name}" cannot be changed`);
      if (policy === 'decrease' && (value as number) > (p.value as number)) problems.push(`Parameter "${name}" may only be lowered from ${String(p.value)}`);
      if (policy === 'increase' && (value as number) < (p.value as number)) problems.push(`Parameter "${name}" may only be raised from ${String(p.value)}`);
    }
    return problems;
  }

  /** Evaluate a rule. Never throws for data problems: they come back as status invalid or error. */
  evaluate(key: string, inputs: Readonly<Record<string, unknown>>, options: EvaluateOptions = {}): RuleResult {
    return this.run(key, inputs, options, []);
  }

  private run(key: string, rawInputs: Readonly<Record<string, unknown>>, options: EvaluateOptions, stack: string[]): RuleResult {
    const rule = this.get(key);
    const def = rule.def;
    const result: RuleResult = { rule: key, status: 'ok', messages: [], inputs: {}, parameters: {}, locals: {} };

    // Inputs
    const problems: string[] = [];
    for (const name of Object.keys(rawInputs)) {
      if (!def.inputs.some((i) => i.key === name)) problems.push(`Unknown input "${name}"`);
    }
    for (const input of def.inputs) {
      const raw = rawInputs[input.key];
      const value = (raw === undefined ? null : raw) as Value;
      result.inputs[input.key] = value;
      problems.push(...checkInput(input, value));
    }

    // Parameters (project overrides apply only to the rule evaluated directly)
    const overrides = stack.length === 0 ? (options.parameters ?? {}) : {};
    problems.push(...this.checkOverrides(key, overrides));
    for (const p of def.parameters ?? []) {
      result.parameters[p.key] = (Object.hasOwn(overrides, p.key) ? overrides[p.key] : p.value) as Value;
    }

    const scope = {
      lookup: (name: string): Value => {
        if (Object.hasOwn(result.locals, name)) return result.locals[name]!;
        if (Object.hasOwn(result.inputs, name)) return result.inputs[name]!;
        if (Object.hasOwn(result.parameters, name)) return result.parameters[name]!;
        throw new EvaluationError(`Unknown name "${name}"`);
      },
      callRule: (target: string, args: Value[]): Value => {
        if (stack.length >= MAX_DEPTH || stack.includes(target) || target === key) throw new EvaluationError(`Rule call cycle through "${target}"`);
        if (!this.has(target)) throw new EvaluationError(`Unknown rule "${target}"`);
        const targetDef = this.definition(target);
        if (args.length > targetDef.inputs.length) throw new EvaluationError(`Too many arguments for rule "${target}"`);
        const named = Object.fromEntries(args.map((a, i) => [targetDef.inputs[i]!.key, a]));
        const r = this.run(target, named, options, [...stack, key]);
        if (r.status === 'ok') return r.value ?? null;
        if (r.status === 'guarded') return null;
        throw new EvaluationError(`Rule "${target}": ${r.messages.join('; ')}`);
      },
    };

    try {
      // Guards run before input problems are reported, so a guard can turn a
      // blank required-for-the-body input into a clean outcome.
      const blankOnly = problems.length > 0 && problems.every((m) => m.endsWith(' is required'));
      if (problems.length === 0 || blankOnly) {
        for (const g of rule.guards) {
          if (evaluateExpression(g.when, scope) === true) {
            result.status = 'guarded';
            result.outcome = g.outcome;
            if (g.message) result.messages.push(g.message);
            return result;
          }
        }
      }
      if (problems.length > 0) {
        result.status = 'invalid';
        result.messages.push(...problems);
        return result;
      }
      for (const l of rule.lets) result.locals[l.key] = evaluateExpression(l.node, scope);
      if (rule.expression) {
        let value = evaluateExpression(rule.expression, scope);
        if (def.output) {
          const t = typeOf(value);
          if (t !== def.output.type && t !== 'null') throw new EvaluationError(`Result must be ${def.output.type}`);
          if (typeof value === 'number' && def.output.precision !== undefined) {
            const f = 10 ** def.output.precision;
            value = Math.round((value + Number.EPSILON * Math.sign(value)) * f) / f;
          }
        }
        result.value = value;
        return result;
      }
      for (const b of rule.bands ?? []) {
        const hit = evaluateExpression(b.when, scope);
        if (typeof hit !== 'boolean') throw new EvaluationError(`Band condition for "${b.outcome}" must be true or false`);
        if (hit) {
          result.outcome = b.outcome;
          result.value = b.outcome;
          return result;
        }
      }
      result.outcome = def.otherwise!;
      result.value = def.otherwise!;
      return result;
    } catch (e) {
      if (!(e instanceof EvaluationError)) throw e;
      result.status = 'error';
      result.messages.push(e.message);
      return result;
    }
  }
}

/** Static checks for one rule against the rest of the set. Returns [code, message] pairs. */
export function analyseRule(def: RuleDef, all: ReadonlyMap<string, RuleDef>): { code: string; message: string; severity: 'error' | 'warning' }[] {
  const out: { code: string; message: string; severity: 'error' | 'warning' }[] = [];
  const err = (code: string, message: string) => out.push({ code, message, severity: 'error' });
  const declared = new Set<string>();
  for (const name of [...def.inputs.map((i) => i.key), ...(def.parameters ?? []).map((p) => p.key), ...(def.let ?? []).map((l) => l.key)]) {
    if (declared.has(name)) err('rule.duplicate_name', `"${name}" is declared more than once`);
    if (isFunctionName(name) || ['and', 'or', 'not', 'true', 'false', 'null'].includes(name)) err('rule.reserved_name', `"${name}" is a reserved word`);
    declared.add(name);
  }
  for (const p of def.parameters ?? []) {
    if ((p.override === 'decrease' || p.override === 'increase') && typeof p.value !== 'number') {
      err('rule.override_type', `Parameter "${p.key}" can only be ${p.override}d if it is a number`);
    }
  }
  for (const i of def.inputs) {
    if (i.type !== 'number' && (i.min !== undefined || i.max !== undefined || i.nonZero)) err('rule.input_bounds', `Input "${i.key}" has numeric bounds but type ${i.type}`);
    if (i.min !== undefined && i.max !== undefined && i.min > i.max) err('rule.input_bounds', `Input "${i.key}" has min > max`);
  }

  const visible = new Set([...def.inputs.map((i) => i.key), ...(def.parameters ?? []).map((p) => p.key)]);
  const check = (source: string, where: string, names: Set<string>) => {
    let node: Node;
    try {
      node = parseExpression(source);
    } catch (e) {
      err('rule.syntax', `${where}: ${(e as Error).message}`);
      return;
    }
    const refs = references(node);
    for (const n of refs.names) if (!names.has(n)) err('rule.unknown_name', `${where}: unknown name "${n}"`);
    for (const f of refs.functions) if (!isFunctionName(f)) err('rule.unknown_function', `${where}: unknown function "${f}"`);
    const walkArity = (n: Node) => {
      if (n.type === 'call') {
        const a = isFunctionName(n.name) ? FUNCTIONS[n.name] : undefined;
        if (a && (n.args.length < a[0] || n.args.length > a[1])) err('rule.arity', `${where}: wrong number of arguments for ${n.name}()`);
        n.args.forEach(walkArity);
      } else if (n.type === 'unary') walkArity(n.operand);
      else if (n.type === 'binary') {
        walkArity(n.left);
        walkArity(n.right);
      }
    };
    walkArity(node);
    for (const c of refs.calls) {
      if (!c.key) {
        err('rule.call_key', `${where}: call() needs a literal rule key`);
        continue;
      }
      const target = all.get(c.key);
      if (!target) err('ref.unknown', `${where}: calls unknown rule "${c.key}"`);
      else {
        const required = target.inputs.filter((i) => i.required !== false).length;
        if (c.arity > target.inputs.length || c.arity < required) {
          err('rule.call_arity', `${where}: rule "${c.key}" takes ${required === target.inputs.length ? required : `${required}-${target.inputs.length}`} argument(s)`);
        }
      }
    }
  };

  const guardNames = new Set(visible);
  def.guards?.forEach((g, i) => check(g.when, `guards[${i}]`, guardNames));
  const scope = new Set(visible);
  def.let?.forEach((l) => {
    check(l.expression, `let ${l.key}`, new Set(scope));
    scope.add(l.key);
  });
  if (def.expression !== undefined) check(def.expression, 'expression', scope);
  def.bands?.forEach((b, i) => check(b.when, `bands[${i}]`, scope));

  if (def.outcomes) {
    const allowed = new Set(def.outcomes);
    const produced = [...(def.guards ?? []).map((g) => g.outcome), ...(def.bands ?? []).map((b) => b.outcome), ...(def.otherwise ? [def.otherwise] : [])];
    for (const o of produced) if (!allowed.has(o)) err('rule.unknown_outcome', `Outcome "${o}" is not in outcomes`);
  }
  return out;
}

/** Rule keys involved in call cycles. */
export function ruleCallCycles(all: ReadonlyMap<string, RuleDef>): string[] {
  const edges = new Map<string, string[]>();
  for (const [key, def] of all) {
    const sources = [...(def.guards ?? []).map((g) => g.when), ...(def.let ?? []).map((l) => l.expression), ...(def.expression ? [def.expression] : []), ...(def.bands ?? []).map((b) => b.when)];
    const targets: string[] = [];
    for (const s of sources) {
      try {
        targets.push(...references(parseExpression(s)).calls.map((c) => c.key).filter((k) => all.has(k)));
      } catch {
        // syntax errors are reported elsewhere
      }
    }
    edges.set(key, targets);
  }
  const inCycle = new Set<string>();
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (k: string, path: string[]) => {
    if (state.get(k) === 'done') return;
    if (state.get(k) === 'visiting') {
      path.slice(path.indexOf(k)).forEach((x) => inCycle.add(x));
      return;
    }
    state.set(k, 'visiting');
    for (const t of edges.get(k) ?? []) visit(t, [...path, k]);
    state.set(k, 'done');
  };
  for (const k of all.keys()) visit(k, []);
  return [...inCycle].sort();
}
