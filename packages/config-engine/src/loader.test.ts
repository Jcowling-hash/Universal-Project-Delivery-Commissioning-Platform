import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPack, loadPackFromDirectory, readPackDirectory } from './loader.js';
import { SCHEMA_DIR, schemaValidators } from './schemas.js';
import { DEMO_PACK_DIR, bookRestorationPack, rawPack } from './testing/fixtures.js';

const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

describe('schemas', () => {
  it('compiles every schema file', () => {
    const v = schemaValidators();
    expect(Object.keys(v.definition)).toHaveLength(10);
    expect(readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.schema.json'))).toHaveLength(13);
  });
});

describe('demo pack', () => {
  it('loads with no issues', async () => {
    const r = await loadPackFromDirectory(DEMO_PACK_DIR);
    expect(r.issues).toEqual([]);
    expect(r.pack?.ref).toBe('demo.fernhollow-orchards@1.0.0');
    expect(r.pack?.list('EntityType').length).toBeGreaterThan(5);
  });

  it('has a stable checksum and frozen definitions', async () => {
    const a = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
    const b = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
    expect(a.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(a.checksum).toBe(b.checksum);
    const t = a.get('EntityType', 'tree-row');
    expect(Object.isFrozen(t)).toBe(true);
    expect(() => {
      (t as { label: string }).label = 'changed';
    }).toThrow();
  });

  it('checksum ignores document layout but not content', async () => {
    const { raw } = await readPackDirectory(DEMO_PACK_DIR);
    const base = buildPack(raw).pack!;
    // Same definitions under different document names.
    const renamed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw.documents)) renamed[`x-${k}`] = v;
    const relaid = buildPack({ manifest: { ...(raw.manifest as object), documents: Object.keys(renamed) }, documents: renamed }).pack!;
    expect(relaid.checksum).toBe(base.checksum);
    const changed = structuredClone(raw);
    (changed.manifest as { version: string }).version = '1.0.1';
    expect(buildPack(changed).pack!.checksum).not.toBe(base.checksum);
  });

  it('round-trips through toJSON', async () => {
    const pack = (await loadPackFromDirectory(DEMO_PACK_DIR)).pack!;
    const json = pack.toJSON();
    const documents = Object.fromEntries(Object.entries(json.definitions).map(([kind, definitions]) => [`${kind}.json`, { kind, definitions }]));
    const again = buildPack({ manifest: { ...json.manifest, documents: Object.keys(documents) }, documents }).pack!;
    expect(again.checksum).toBe(pack.checksum);
  });
});

describe('validation errors', () => {
  it('reports schema errors with locations', () => {
    const r = buildPack(rawPack([{ kind: 'EntityType', definitions: [{ key: 'Bad Key', label: 'x', entityClass: 'asset', extra: 1 }] }]));
    expect(r.pack).toBeUndefined();
    expect(codes(r)).toContain('schema.definition');
    expect(r.issues.map((i) => i.message).join()).toContain('unknown property "extra"');
    expect(r.issues.some((i) => i.location === '/definitions/0/key')).toBe(true);
  });

  it('rejects an invalid manifest', () => {
    const r = buildPack({ manifest: { id: 'x', version: 'one' }, documents: {} });
    expect(codes(r)).toContain('schema.manifest');
  });

  it('rejects incompatible engine ranges', () => {
    const r = buildPack(rawPack([{ kind: 'Taxonomy', definitions: [] }], { engine: '^2.0.0' }));
    expect(codes(r)).toContain('manifest.engine_incompatible');
  });

  it('rejects missing documents and warns on unlisted ones', () => {
    const raw = rawPack([{ kind: 'Taxonomy', definitions: [] }]);
    (raw.manifest as { documents: string[] }).documents.push('missing.json');
    raw.documents['stray.json'] = { kind: 'Taxonomy', definitions: [] };
    const r = buildPack(raw);
    expect(codes(r)).toEqual(expect.arrayContaining(['manifest.missing_document', 'manifest.unlisted_document']));
  });

  it('rejects duplicate keys across documents', () => {
    const tax = { key: 'a', label: 'A', terms: [{ key: 't', label: 'T' }] };
    const r = buildPack(rawPack([{ kind: 'Taxonomy', definitions: [tax] }, { kind: 'Taxonomy', definitions: [tax] }]));
    expect(codes(r)).toContain('definition.duplicate_key');
  });

  it('reports unknown references, inheritance cycles and class mismatches', () => {
    const r = buildPack(
      rawPack([
        {
          kind: 'EntityType',
          definitions: [
            { key: 'a', label: 'A', entityClass: 'asset', parent: 'b', naming: 'nope' },
            { key: 'b', label: 'B', entityClass: 'asset', parent: 'a' },
            { key: 'c', label: 'C', entityClass: 'location', parent: 'a', classifications: { missing: 'x' } },
          ],
        },
      ]),
    );
    expect(codes(r)).toEqual(expect.arrayContaining(['ref.unknown', 'entity_type.cycle', 'entity_type.class_mismatch']));
  });

  it('reports bad naming templates and workflow structure', () => {
    const r = buildPack(
      rawPack([
        { kind: 'NamingScheme', definitions: [{ key: 'n', label: 'N', template: '{a|shout}-{seq}' }] },
        {
          kind: 'Workflow',
          definitions: [
            {
              key: 'w',
              label: 'W',
              initialState: 's1',
              states: [{ key: 's1', label: 'S1', category: 'not_started' }],
              transitions: [{ key: 't', label: 'T', from: ['s1'], to: 'nowhere' }],
            },
          ],
        },
      ]),
    );
    expect(codes(r)).toEqual(expect.arrayContaining(['naming.invalid', 'workflow.unknown_state']));
  });

  it('enforces document structure shape', () => {
    const r = buildPack(
      rawPack([
        {
          kind: 'DocumentStructure',
          definitions: [
            {
              key: 'd',
              label: 'D',
              nodes: [
                { key: 'f', label: 'F', type: 'folder' },
                { key: 'l', label: 'L', type: 'list', children: [{ key: 'x', label: 'X', type: 'folder' }] },
                { key: 'lib', label: 'Lib {broken', type: 'library', children: [{ key: 'y', label: 'Y', type: 'library' }] },
              ],
            },
          ],
        },
      ]),
    );
    expect(codes(r)).toEqual(
      expect.arrayContaining([
        'document_structure.root_folder',
        'document_structure.list_children',
        'document_structure.nested_container',
        'document_structure.label',
      ]),
    );
  });

  it('accepts a second unrelated pack', () => {
    const r = buildPack(bookRestorationPack());
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.pack?.id).toBe('demo.book-restoration');
  });
});

describe('directory loading', () => {
  it('refuses document paths outside the pack directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pack-'));
    writeFileSync(join(dir, 'pack.json'), JSON.stringify({ id: 'p', version: '1.0.0', name: 'P', engine: '^1.0.0', documents: ['../outside.json'] }));
    const r = await loadPackFromDirectory(dir);
    expect(codes(r)).toContain('manifest.path_escape');
  });

  it('reports parse errors per document', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pack-'));
    writeFileSync(join(dir, 'pack.yaml'), 'id: p\nversion: 1.0.0\nname: P\nengine: ^1.0.0\ndocuments: [a.yaml]\n');
    writeFileSync(join(dir, 'a.yaml'), 'kind: [unclosed');
    const r = await loadPackFromDirectory(dir);
    expect(codes(r)).toContain('parse.document');
  });
});
