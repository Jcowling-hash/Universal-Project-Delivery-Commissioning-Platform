/**
 * A small, deterministic expression language for configured rules. No access
 * to the host language: expressions are parsed into a tree and evaluated by
 * this module only.
 *
 *   expr     := or
 *   or       := and ( "or" and )*
 *   and      := not ( "and" not )*
 *   not      := "not" not | compare
 *   compare  := sum ( ( "==" | "!=" | "<" | "<=" | ">" | ">=" ) sum )?
 *   sum      := product ( ( "+" | "-" ) product )*
 *   product  := unary ( ( "*" | "/" | "%" ) unary )*
 *   unary    := "-" unary | power
 *   power    := primary ( "^" unary )?            right-associative
 *   primary  := number | string | "true" | "false" | "null"
 *             | name | name "(" args ")" | "(" expr ")"
 *
 * Values are numbers, strings, booleans or null. Arithmetic on null, division
 * by zero and non-finite results are errors; rules handle blanks with guards.
 */

export type Value = number | string | boolean | null;

export class ExpressionSyntaxError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(`${message} at position ${position}`);
    this.name = 'ExpressionSyntaxError';
  }
}

export class EvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvaluationError';
  }
}

export type Node =
  | { type: 'literal'; value: Value }
  | { type: 'name'; name: string }
  | { type: 'unary'; op: '-' | 'not'; operand: Node }
  | { type: 'binary'; op: string; left: Node; right: Node }
  | { type: 'call'; name: string; args: Node[] };

// ---- Lexer -------------------------------------------------------------------

type Token =
  | { kind: 'number'; value: number; pos: number }
  | { kind: 'string'; value: string; pos: number }
  | { kind: 'name'; value: string; pos: number }
  | { kind: 'op'; value: string; pos: number }
  | { kind: 'end'; pos: number };

const OPERATORS = ['==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '/', '%', '^', '(', ')', ','];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const number = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i));
    if (number) {
      tokens.push({ kind: 'number', value: Number(number[0]), pos: i });
      i += number[0].length;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = source.indexOf(ch, i + 1);
      if (end < 0) throw new ExpressionSyntaxError('Unterminated string', i);
      tokens.push({ kind: 'string', value: source.slice(i + 1, end), pos: i });
      i = end + 1;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
    if (name) {
      tokens.push({ kind: 'name', value: name[0], pos: i });
      i += name[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => source.startsWith(o, i));
    if (!op) throw new ExpressionSyntaxError(`Unexpected character "${ch}"`, i);
    tokens.push({ kind: 'op', value: op, pos: i });
    i += op.length;
  }
  tokens.push({ kind: 'end', pos: source.length });
  return tokens;
}

// ---- Parser ------------------------------------------------------------------

const KEYWORDS = new Set(['and', 'or', 'not', 'true', 'false', 'null']);

export function parseExpression(source: string): Node {
  const tokens = tokenize(source);
  let p = 0;
  const peek = () => tokens[p]!;
  const isOp = (v: string) => peek().kind === 'op' && (peek() as { value: string }).value === v;
  const isWord = (v: string) => peek().kind === 'name' && (peek() as { value: string }).value === v;
  const expectOp = (v: string) => {
    if (!isOp(v)) throw new ExpressionSyntaxError(`Expected "${v}"`, peek().pos);
    p++;
  };

  const or = (): Node => {
    let left = and();
    while (isWord('or')) {
      p++;
      left = { type: 'binary', op: 'or', left, right: and() };
    }
    return left;
  };
  const and = (): Node => {
    let left = not();
    while (isWord('and')) {
      p++;
      left = { type: 'binary', op: 'and', left, right: not() };
    }
    return left;
  };
  const not = (): Node => {
    if (isWord('not')) {
      p++;
      return { type: 'unary', op: 'not', operand: not() };
    }
    return compare();
  };
  const compare = (): Node => {
    const left = sum();
    for (const op of ['==', '!=', '<=', '>=', '<', '>']) {
      if (isOp(op)) {
        p++;
        return { type: 'binary', op, left, right: sum() };
      }
    }
    return left;
  };
  const sum = (): Node => {
    let left = product();
    while (isOp('+') || isOp('-')) {
      const op = (tokens[p++] as { value: string }).value;
      left = { type: 'binary', op, left, right: product() };
    }
    return left;
  };
  const product = (): Node => {
    let left = unary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = (tokens[p++] as { value: string }).value;
      left = { type: 'binary', op, left, right: unary() };
    }
    return left;
  };
  const unary = (): Node => {
    if (isOp('-')) {
      p++;
      return { type: 'unary', op: '-', operand: unary() };
    }
    return power();
  };
  const power = (): Node => {
    const base = primary();
    if (isOp('^')) {
      p++;
      return { type: 'binary', op: '^', left: base, right: unary() };
    }
    return base;
  };
  const primary = (): Node => {
    const t = peek();
    if (t.kind === 'number') {
      p++;
      return { type: 'literal', value: t.value };
    }
    if (t.kind === 'string') {
      p++;
      return { type: 'literal', value: t.value };
    }
    if (t.kind === 'name') {
      p++;
      if (t.value === 'true') return { type: 'literal', value: true };
      if (t.value === 'false') return { type: 'literal', value: false };
      if (t.value === 'null') return { type: 'literal', value: null };
      if (KEYWORDS.has(t.value)) throw new ExpressionSyntaxError(`Unexpected "${t.value}"`, t.pos);
      if (isOp('(')) {
        p++;
        const args: Node[] = [];
        if (!isOp(')')) {
          args.push(or());
          while (isOp(',')) {
            p++;
            args.push(or());
          }
        }
        expectOp(')');
        return { type: 'call', name: t.value, args };
      }
      return { type: 'name', name: t.value };
    }
    if (isOp('(')) {
      p++;
      const inner = or();
      expectOp(')');
      return inner;
    }
    throw new ExpressionSyntaxError(t.kind === 'end' ? 'Unexpected end of expression' : 'Unexpected token', t.pos);
  };

  const node = or();
  if (peek().kind !== 'end') throw new ExpressionSyntaxError('Unexpected token', peek().pos);
  return node;
}

// ---- Functions -----------------------------------------------------------------

/** Built-in functions: [min arity, max arity]. "if", "isSet" and "coalesce" are evaluated lazily. */
export const FUNCTIONS: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  abs: [1, 1],
  min: [1, Infinity],
  max: [1, Infinity],
  sqrt: [1, 1],
  pow: [2, 2],
  round: [1, 2],
  floor: [1, 1],
  ceil: [1, 1],
  pi: [0, 0],
  if: [3, 3],
  isSet: [1, 1],
  coalesce: [1, Infinity],
  call: [1, Infinity],
});

/** True for built-in function names (own keys only, so "constructor" and friends are not functions). */
export function isFunctionName(name: string): boolean {
  return Object.hasOwn(FUNCTIONS, name);
}

/** Names an expression reads and rule keys it calls (first argument of call). */
export function references(node: Node): { names: Set<string>; calls: { key: string; arity: number }[]; functions: Set<string> } {
  const names = new Set<string>();
  const functions = new Set<string>();
  const calls: { key: string; arity: number }[] = [];
  const walk = (n: Node) => {
    switch (n.type) {
      case 'name':
        names.add(n.name);
        break;
      case 'unary':
        walk(n.operand);
        break;
      case 'binary':
        walk(n.left);
        walk(n.right);
        break;
      case 'call':
        functions.add(n.name);
        if (n.name === 'call') {
          const first = n.args[0];
          if (first?.type === 'literal' && typeof first.value === 'string') calls.push({ key: first.value, arity: n.args.length - 1 });
          else calls.push({ key: '', arity: n.args.length - 1 });
          n.args.slice(1).forEach(walk);
        } else n.args.forEach(walk);
        break;
      case 'literal':
        break;
    }
  };
  walk(node);
  return { names, calls, functions };
}

// ---- Evaluator -----------------------------------------------------------------

export interface Scope {
  lookup(name: string): Value;
  /** Evaluate another rule (for call("key", ...)). */
  callRule?(key: string, args: Value[]): Value;
}

function num(v: Value, what: string): number {
  if (v === null) throw new EvaluationError(`${what} is not set`);
  if (typeof v !== 'number') throw new EvaluationError(`${what} must be a number`);
  return v;
}

function finite(n: number, what: string): number {
  if (!Number.isFinite(n)) throw new EvaluationError(`${what} is not a finite number`);
  return n;
}

function bool(v: Value, what: string): boolean {
  if (typeof v !== 'boolean') throw new EvaluationError(`${what} must be true or false`);
  return v;
}

function describe(n: Node): string {
  return n.type === 'name' ? `"${n.name}"` : 'a value';
}

export function evaluateExpression(node: Node, scope: Scope): Value {
  const ev = (n: Node): Value => {
    switch (n.type) {
      case 'literal':
        return n.value;
      case 'name':
        return scope.lookup(n.name);
      case 'unary':
        if (n.op === '-') return -num(ev(n.operand), describe(n.operand));
        return !bool(ev(n.operand), describe(n.operand));
      case 'binary': {
        if (n.op === 'and') return bool(ev(n.left), describe(n.left)) && bool(ev(n.right), describe(n.right));
        if (n.op === 'or') return bool(ev(n.left), describe(n.left)) || bool(ev(n.right), describe(n.right));
        const a = ev(n.left);
        const b = ev(n.right);
        if (n.op === '==') return a === b;
        if (n.op === '!=') return a !== b;
        if (['<', '<=', '>', '>='].includes(n.op)) {
          if (typeof a === 'string' && typeof b === 'string') {
            return n.op === '<' ? a < b : n.op === '<=' ? a <= b : n.op === '>' ? a > b : a >= b;
          }
          const x = num(a, describe(n.left));
          const y = num(b, describe(n.right));
          return n.op === '<' ? x < y : n.op === '<=' ? x <= y : n.op === '>' ? x > y : x >= y;
        }
        const x = num(a, describe(n.left));
        const y = num(b, describe(n.right));
        switch (n.op) {
          case '+':
            return finite(x + y, 'Result');
          case '-':
            return finite(x - y, 'Result');
          case '*':
            return finite(x * y, 'Result');
          case '/':
          case '%':
            if (y === 0) throw new EvaluationError(`Division by zero (${describe(n.right)} is 0)`);
            return finite(n.op === '/' ? x / y : x % y, 'Result');
          case '^':
            return finite(x ** y, 'Result');
        }
        throw new EvaluationError(`Unknown operator "${n.op}"`);
      }
      case 'call':
        return callFunction(n, ev, scope);
    }
  };
  return ev(node);
}

function callFunction(n: Extract<Node, { type: 'call' }>, ev: (n: Node) => Value, scope: Scope): Value {
  const arity = Object.hasOwn(FUNCTIONS, n.name) ? FUNCTIONS[n.name] : undefined;
  if (!arity) throw new EvaluationError(`Unknown function "${n.name}"`);
  if (n.args.length < arity[0] || n.args.length > arity[1]) throw new EvaluationError(`Wrong number of arguments for ${n.name}()`);
  switch (n.name) {
    case 'if':
      return bool(ev(n.args[0]!), 'if() condition') ? ev(n.args[1]!) : ev(n.args[2]!);
    case 'isSet': {
      const v = ev(n.args[0]!);
      return v !== null && !(typeof v === 'string' && v.trim() === '');
    }
    case 'coalesce':
      for (const a of n.args) {
        const v = ev(a);
        if (v !== null) return v;
      }
      return null;
    case 'call': {
      const key = ev(n.args[0]!);
      if (typeof key !== 'string') throw new EvaluationError('call() needs a rule key');
      if (!scope.callRule) throw new EvaluationError('Rule calls are not available here');
      return scope.callRule(key, n.args.slice(1).map(ev));
    }
    case 'pi':
      return Math.PI;
  }
  const xs = n.args.map((a, i) => num(ev(a), `Argument ${i + 1} of ${n.name}()`));
  switch (n.name) {
    case 'abs':
      return Math.abs(xs[0]!);
    case 'min':
      return Math.min(...xs);
    case 'max':
      return Math.max(...xs);
    case 'sqrt':
      if (xs[0]! < 0) throw new EvaluationError('sqrt() of a negative number');
      return Math.sqrt(xs[0]!);
    case 'pow':
      return finite(xs[0]! ** xs[1]!, 'pow()');
    case 'round': {
      const places = xs[1] ?? 0;
      if (!Number.isInteger(places) || places < 0 || places > 12) throw new EvaluationError('round() places must be a whole number from 0 to 12');
      const f = 10 ** places;
      return Math.round((xs[0]! + Number.EPSILON * Math.sign(xs[0]!)) * f) / f;
    }
    case 'floor':
      return Math.floor(xs[0]!);
    case 'ceil':
      return Math.ceil(xs[0]!);
  }
  throw new EvaluationError(`Unknown function "${n.name}"`);
}
