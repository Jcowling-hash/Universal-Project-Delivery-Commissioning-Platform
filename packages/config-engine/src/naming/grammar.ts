/**
 * Naming token grammar.
 *
 *   template := ( literal | token )*
 *   literal  := any characters except "{" and "}"; "{{" and "}}" escape braces
 *   token    := "{" path ( ":" format )? ( "|" filter )* "}"
 *   path     := ident ( "." ident )*          ident := [A-Za-z_][A-Za-z0-9_]*
 *   format   := digits                          (minimum width; zero-padded for numbers)
 *   filter   := name ( "(" arg ( "," arg )* ")" )?
 *
 * The reserved path "seq" is the sequence counter allocated per scope.
 *
 * Examples:
 *   "{project.code}-{type.code}-{seq:3}"   ->  "P01-RV-007"
 *   "{site.name|slug|truncate(12)}"        ->  "north-paddoc"
 */

export interface FilterCall {
  name: string;
  args: string[];
}

export interface LiteralSegment {
  type: 'literal';
  text: string;
}

export interface TokenSegment {
  type: 'token';
  path: string;
  width?: number;
  filters: FilterCall[];
  /** Source text including braces, for error messages. */
  raw: string;
  offset: number;
}

export type Segment = LiteralSegment | TokenSegment;

export const SEQUENCE_PATH = 'seq';

export class NamingSyntaxError extends Error {
  readonly offset: number;
  constructor(message: string, template: string, offset: number) {
    super(`${message} at position ${offset} in "${template}"`);
    this.name = 'NamingSyntaxError';
    this.offset = offset;
  }
}

const PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FILTER_RE = /^([a-z][a-zA-Z0-9]*)(?:\((.*)\))?$/;

export function parseTemplate(template: string): Segment[] {
  const segments: Segment[] = [];
  let literal = '';
  let i = 0;
  const flushLiteral = () => {
    if (literal) segments.push({ type: 'literal', text: literal });
    literal = '';
  };
  while (i < template.length) {
    const ch = template[i]!;
    if (ch === '{' && template[i + 1] === '{') {
      literal += '{';
      i += 2;
      continue;
    }
    if (ch === '}' && template[i + 1] === '}') {
      literal += '}';
      i += 2;
      continue;
    }
    if (ch === '}') throw new NamingSyntaxError('Unmatched "}"', template, i);
    if (ch !== '{') {
      literal += ch;
      i += 1;
      continue;
    }
    const close = template.indexOf('}', i + 1);
    if (close === -1) throw new NamingSyntaxError('Unclosed token', template, i);
    const body = template.slice(i + 1, close);
    if (body.includes('{')) throw new NamingSyntaxError('Nested "{" inside token', template, i);
    flushLiteral();
    segments.push(parseToken(body, template, i));
    i = close + 1;
  }
  flushLiteral();
  return segments;
}

function parseToken(body: string, template: string, offset: number): TokenSegment {
  const [head = '', ...filterParts] = splitTopLevel(body, '|');
  const [pathPart = '', format, ...extra] = head.split(':');
  const path = pathPart.trim();
  if (!PATH_RE.test(path)) throw new NamingSyntaxError(`Invalid token path "${path}"`, template, offset);
  if (extra.length > 0) throw new NamingSyntaxError('Too many ":" in token', template, offset);
  let width: number | undefined;
  if (format !== undefined) {
    if (!/^\d+$/.test(format.trim())) throw new NamingSyntaxError(`Invalid width "${format}"`, template, offset);
    width = Number(format.trim());
    if (width < 1 || width > 32) throw new NamingSyntaxError('Width must be between 1 and 32', template, offset);
  }
  const filters = filterParts.map((part) => {
    const m = FILTER_RE.exec(part.trim());
    if (!m) throw new NamingSyntaxError(`Invalid filter "${part.trim()}"`, template, offset);
    const args = m[2] === undefined ? [] : m[2].split(',').map((a) => a.trim());
    return { name: m[1]!, args };
  });
  const token: TokenSegment = { type: 'token', path, filters, raw: `{${body}}`, offset };
  if (width !== undefined) token.width = width;
  return token;
}

function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === sep && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

export function tokensOf(segments: readonly Segment[]): TokenSegment[] {
  return segments.filter((s): s is TokenSegment => s.type === 'token');
}
