import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadPackFromDirectory } from './loader.js';
import { DEMO_PACK_DIR } from './testing/fixtures.js';

/**
 * Guard: the engine must know nothing about any pack's domain. Every key and
 * label in the demo pack is checked against the engine source and schemas.
 */
const SRC = fileURLToPath(new URL('./', import.meta.url));
const SCHEMAS = fileURLToPath(new URL('../schemas/', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === 'testing' ? [] : files(full);
    return name.endsWith('.test.ts') ? [] : [full];
  });
}

describe('engine stays domain-neutral', () => {
  it('contains no demo pack vocabulary', async () => {
    const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
    const vocabulary = new Set<string>();
    for (const t of pack.list('EntityType')) [t.key, t.label].forEach((w) => vocabulary.add(w.toLowerCase()));
    for (const t of pack.list('Taxonomy')) for (const term of pack.terms(t.key).values()) vocabulary.add(term.term.label.toLowerCase());
    vocabulary.add('fernhollow');
    const corpus = [...files(SRC), ...files(SCHEMAS)].map((f) => readFileSync(f, 'utf8').toLowerCase()).join('\n');
    const leaks = [...vocabulary].filter((w) => w.length > 4 && corpus.includes(w));
    expect(leaks).toEqual([]);
  });
});
