import type { NamingMode, NamingSchemeDef } from '../types.js';
import { getPath } from '../paths.js';
import { FILTERS } from './filters.js';
import { parseTemplate, SEQUENCE_PATH, tokensOf, type Segment, type TokenSegment } from './grammar.js';

export class NamingError extends Error {
  readonly missing: string[];
  constructor(message: string, missing: string[] = []) {
    super(message);
    this.name = 'NamingError';
    this.missing = missing;
  }
}

/** Allocates sequence numbers. Implementations must be atomic per scope key. */
export interface SequenceAllocator {
  next(scopeKey: string, start: number): Promise<number> | number;
}

export class InMemorySequenceAllocator implements SequenceAllocator {
  private readonly counters = new Map<string, number>();
  next(scopeKey: string, start: number): number {
    const value = this.counters.has(scopeKey) ? this.counters.get(scopeKey)! + 1 : start;
    this.counters.set(scopeKey, value);
    return value;
  }
}

export interface AcceptedName {
  /** The name to store: the supplied text with surrounding whitespace removed. */
  name: string;
  /** Empty when the name is acceptable. */
  problems: string[];
  /** Token values when the name matches the template, else null. */
  parsed: ParsedName | null;
}

export interface ParsedName {
  /** Rendered value of each token, keyed by token path. */
  tokens: Record<string, string>;
  sequence?: number;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A naming scheme compiled for rendering, parsing and validating names. */
export class CompiledNamingScheme {
  readonly key: string;
  readonly segments: Segment[];
  readonly tokens: TokenSegment[];
  readonly usesSequence: boolean;
  readonly scopePaths: string[];
  private readonly matcher: RegExp;

  constructor(readonly definition: NamingSchemeDef) {
    this.key = definition.key;
    this.segments = parseTemplate(definition.template);
    this.tokens = tokensOf(this.segments);
    for (const token of this.tokens) {
      for (const filter of token.filters) {
        const spec = FILTERS[filter.name];
        if (!spec) throw new NamingError(`Unknown filter "${filter.name}" in ${token.raw}`);
        const [min, max] = spec.arity;
        if (filter.args.length < min || filter.args.length > max) {
          throw new NamingError(`Filter "${filter.name}" takes ${min === max ? min : `${min}-${max}`} argument(s) in ${token.raw}`);
        }
      }
    }
    const seqTokens = this.tokens.filter((t) => t.path === SEQUENCE_PATH);
    if (seqTokens.length > 1) throw new NamingError('A naming template may contain at most one {seq} token');
    this.usesSequence = seqTokens.length === 1;
    const valuePaths = [...new Set(this.tokens.filter((t) => t.path !== SEQUENCE_PATH).map((t) => t.path))];
    this.scopePaths = definition.sequence?.scope ?? valuePaths;
    for (const p of this.scopePaths) {
      if (!valuePaths.includes(p)) throw new NamingError(`Sequence scope "${p}" is not a token in the template`);
    }
    for (const p of Object.keys(definition.tokens ?? {})) {
      if (!this.tokens.some((t) => t.path === p)) throw new NamingError(`Token constraint "${p}" is not a token in the template`);
    }
    this.matcher = this.buildMatcher();
  }

  /** generate: rendered by the platform. validate: supplied and must match. preserve: supplied and kept exactly. */
  get mode(): NamingMode {
    return this.definition.mode ?? 'generate';
  }

  /** Context paths that scope uniqueness of names; empty means tenant-wide. */
  get uniqueWithin(): string[] {
    return this.definition.uniqueWithin ?? [];
  }

  /**
   * Check a name supplied from outside (typed in, imported). In preserve mode
   * any non-empty name within maxLength is kept exactly as issued; the
   * template is only used to parse it when it happens to match. In the other
   * modes the name must match the template.
   */
  accept(supplied: string): AcceptedName {
    const name = supplied.trim();
    const parsed = this.parse(name);
    let problems: string[];
    if (this.mode === 'preserve') {
      problems = [];
      if (name === '') problems.push('is empty');
      if (this.definition.maxLength !== undefined && name.length > this.definition.maxLength) {
        problems.push(`longer than ${this.definition.maxLength} characters`);
      }
    } else {
      problems = name === '' ? ['is empty'] : this.check(name);
    }
    return { name, problems, parsed };
  }

  /** Every non-sequence token path the template needs from the context. */
  get contextPaths(): string[] {
    return [...new Set(this.tokens.filter((t) => t.path !== SEQUENCE_PATH).map((t) => t.path))];
  }

  private isRequired(path: string): boolean {
    return this.definition.tokens?.[path]?.required ?? true;
  }

  private renderToken(token: TokenSegment, context: unknown, seq: number | undefined): string {
    let value: string;
    if (token.path === SEQUENCE_PATH) {
      if (seq === undefined) throw new NamingError('Sequence value required to render this name', [SEQUENCE_PATH]);
      value = String(seq);
      if (token.width) value = value.padStart(token.width, '0');
    } else {
      const raw = getPath(context, token.path);
      value = raw === undefined || raw === null ? '' : String(raw);
      if (token.width) value = value.padStart(token.width, /^\d+$/.test(value) ? '0' : ' ');
    }
    for (const f of token.filters) value = FILTERS[f.name]!.fn(value, f.args);
    return value;
  }

  /** Paths that are required but missing from the context. */
  missingPaths(context: unknown): string[] {
    return this.contextPaths.filter((p) => {
      const token = this.tokens.find((t) => t.path === p)!;
      return this.isRequired(p) && this.renderToken(token, context, 0) === '';
    });
  }

  /** Key identifying the counter a name draws its sequence from. */
  scopeKey(context: unknown): string {
    const parts = this.scopePaths.map((p) => {
      const token = this.tokens.find((t) => t.path === p)!;
      return `${p}=${this.renderToken(token, context, 0)}`;
    });
    return [this.key, ...parts].join('|');
  }

  /** Render a name from a context and (if the template uses one) a sequence value. Validates the result. */
  render(context: unknown, seq?: number): string {
    const missing = this.missingPaths(context);
    if (missing.length > 0) throw new NamingError(`Missing values for ${missing.join(', ')}`, missing);
    const name = this.segments
      .map((s) => (s.type === 'literal' ? s.text : this.renderToken(s, context, seq)))
      .join('');
    const problems = this.check(name);
    if (problems.length > 0) throw new NamingError(`Rendered name "${name}" is invalid: ${problems.join('; ')}`);
    return name;
  }

  /** Allocate a sequence number (if needed) and render. Only for schemes in generate mode. */
  async generate(context: unknown, allocator: SequenceAllocator): Promise<string> {
    if (this.mode !== 'generate') {
      throw new NamingError(`Naming scheme "${this.key}" is in ${this.mode} mode: names are supplied, not generated`);
    }
    const missing = this.missingPaths(context);
    if (missing.length > 0) throw new NamingError(`Missing values for ${missing.join(', ')}`, missing);
    const seq = this.usesSequence
      ? await allocator.next(this.scopeKey(context), this.definition.sequence?.start ?? 1)
      : undefined;
    return this.render(context, seq);
  }

  /** Split an existing name back into token values, or return null when it does not conform. */
  parse(name: string): ParsedName | null {
    const m = this.matcher.exec(name);
    if (!m) return null;
    const tokens: Record<string, string> = {};
    let sequence: number | undefined;
    this.tokens.forEach((t, idx) => {
      const value = m.groups?.[`t${idx}`] ?? '';
      if (t.path === SEQUENCE_PATH) sequence = Number(value);
      else if (!(t.path in tokens)) tokens[t.path] = value;
    });
    const result: ParsedName = { tokens };
    if (sequence !== undefined) result.sequence = sequence;
    return result;
  }

  /** Problems with a candidate name; empty when it conforms. */
  check(name: string): string[] {
    const problems: string[] = [];
    if (this.definition.maxLength !== undefined && name.length > this.definition.maxLength) {
      problems.push(`longer than ${this.definition.maxLength} characters`);
    }
    if (!this.matcher.test(name)) problems.push(`does not match template "${this.definition.template}"`);
    return problems;
  }

  private buildMatcher(): RegExp {
    let tokenIndex = 0;
    const source = this.segments
      .map((s) => {
        if (s.type === 'literal') return escapeRegExp(s.text);
        const idx = tokenIndex++;
        const constraint = this.definition.tokens?.[s.path]?.pattern;
        let body: string;
        if (constraint) body = `(?:${constraint})`;
        else if (s.path === SEQUENCE_PATH) body = `\\d{${s.width ?? 1},}`;
        else body = '.+?';
        if (!this.isRequired(s.path) && s.path !== SEQUENCE_PATH) body = `(?:${body})?`;
        return `(?<t${idx}>${body})`;
      })
      .join('');
    return new RegExp(`^${source}$`, 'u');
  }
}

export function compileNamingScheme(definition: NamingSchemeDef): CompiledNamingScheme {
  return new CompiledNamingScheme(definition);
}
