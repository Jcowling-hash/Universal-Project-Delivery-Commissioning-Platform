import { describe, expect, it } from 'vitest';
import { buildPack } from './loader.js';
import { rawPack } from './testing/fixtures.js';

const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);
const structure = (site: Record<string, unknown>) =>
  rawPack([
    {
      kind: 'DocumentStructure',
      definitions: [{ key: 's', label: 'S', site, nodes: [{ key: 'a', label: 'A', type: 'library' }] }],
    },
  ]);

describe('DocumentStructure site (engine 1.2)', () => {
  it('accepts site templates', () => {
    const r = buildPack(structure({ title: '{project.code} {project.name}', slug: '{project.code}', template: 'publishing' }));
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.pack?.get('DocumentStructure', 's').site?.template).toBe('publishing');
  });

  it('rejects malformed templates and unknown site templates', () => {
    expect(codes(buildPack(structure({ title: '{project.code', slug: 'x' })))).toContain('document_structure.site_template');
    expect(codes(buildPack(structure({ title: 'x', slug: 'x', template: 'other' })))).toContain('schema.definition');
  });
});
