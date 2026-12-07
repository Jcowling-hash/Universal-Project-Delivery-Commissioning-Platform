import { describe, expect, it } from 'vitest';
import { NamingSyntaxError, parseTemplate } from './grammar.js';
import { InMemorySequenceAllocator, NamingError, compileNamingScheme } from './scheme.js';

describe('token grammar', () => {
  it('parses literals, tokens, widths and filters', () => {
    expect(parseTemplate('A-{x.y:3|upper|pad(5,_)}{{z}}')).toEqual([
      { type: 'literal', text: 'A-' },
      {
        type: 'token',
        path: 'x.y',
        width: 3,
        filters: [
          { name: 'upper', args: [] },
          { name: 'pad', args: ['5', '_'] },
        ],
        raw: '{x.y:3|upper|pad(5,_)}',
        offset: 2,
      },
      { type: 'literal', text: '{z}' },
    ]);
  });

  it.each([
    ['{unclosed', 'Unclosed token'],
    ['stray}', 'Unmatched'],
    ['{bad path}', 'Invalid token path'],
    ['{a:x}', 'Invalid width'],
    ['{a|9bad}', 'Invalid filter'],
    ['{a{b}}', 'Nested'],
  ])('rejects %s', (template, message) => {
    expect(() => parseTemplate(template)).toThrow(NamingSyntaxError);
    expect(() => parseTemplate(template)).toThrow(message);
  });
});

describe('naming schemes', () => {
  const scheme = compileNamingScheme({
    key: 'tag',
    label: 'Tag',
    template: '{owner.code|upper}-{kind.code}-{seq:4}',
    tokens: { 'owner.code': { pattern: '[A-Z]{2,4}' }, 'kind.code': { pattern: '[A-Z]{1,3}' } },
    sequence: { scope: ['owner.code', 'kind.code'], start: 1 },
    maxLength: 16,
  });

  it('renders with a supplied sequence', () => {
    expect(scheme.render({ owner: { code: 'abc' }, kind: { code: 'K' } }, 7)).toBe('ABC-K-0007');
  });

  it('allocates sequences per scope', async () => {
    const seq = new InMemorySequenceAllocator();
    const ctx = (o: string, k: string) => ({ owner: { code: o }, kind: { code: k } });
    expect(await scheme.generate(ctx('AB', 'X'), seq)).toBe('AB-X-0001');
    expect(await scheme.generate(ctx('AB', 'X'), seq)).toBe('AB-X-0002');
    expect(await scheme.generate(ctx('AB', 'Y'), seq)).toBe('AB-Y-0001');
    expect(await scheme.generate(ctx('CD', 'X'), seq)).toBe('CD-X-0001');
  });

  it('parses names back into token values', () => {
    expect(scheme.parse('ABC-K-0042')).toEqual({ tokens: { 'owner.code': 'ABC', 'kind.code': 'K' }, sequence: 42 });
    expect(scheme.parse('ABC-K-42')).toBeNull();
    expect(scheme.parse('abc-K-0042')).toBeNull();
  });

  it('reports missing values and invalid output', () => {
    expect(() => scheme.render({ owner: { code: 'AB' } }, 1)).toThrow(NamingError);
    try {
      scheme.render({ owner: { code: 'AB' } }, 1);
    } catch (e) {
      expect((e as NamingError).missing).toEqual(['kind.code']);
    }
    expect(() => scheme.render({ owner: { code: 'TOOLONG' }, kind: { code: 'K' } }, 1)).toThrow('invalid');
  });

  it('checks maxLength', () => {
    const s = compileNamingScheme({ key: 'n', label: 'N', template: '{a}', maxLength: 3 });
    expect(s.check('abcd')).toContain('longer than 3 characters');
  });

  it('applies filters', () => {
    const s = compileNamingScheme({ key: 'n', label: 'N', template: '{t|slug|truncate(10)}_{n:3}_{e|default(none)}', tokens: { e: { required: false } } });
    expect(s.render({ t: 'Äpfel & Birnen Süd', n: 7 })).toBe('apfel-birn_007_none');
  });

  it('rejects unknown filters, wrong arity, multiple seq tokens and bad scope', () => {
    expect(() => compileNamingScheme({ key: 'n', label: 'N', template: '{a|nope}' })).toThrow('Unknown filter');
    expect(() => compileNamingScheme({ key: 'n', label: 'N', template: '{a|truncate}' })).toThrow('argument');
    expect(() => compileNamingScheme({ key: 'n', label: 'N', template: '{seq}{seq}' })).toThrow('at most one');
    expect(() => compileNamingScheme({ key: 'n', label: 'N', template: '{a}{seq}', sequence: { scope: ['b'] } })).toThrow('scope');
  });
});
