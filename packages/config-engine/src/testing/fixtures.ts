import { fileURLToPath } from 'node:url';
import type { RawPack } from '../loader.js';

export const DEMO_PACK_DIR = fileURLToPath(new URL('../../fixtures/packs/demo-orchard/', import.meta.url));
export const FIXTURE_PACKS_DIR = fileURLToPath(new URL('../../fixtures/packs/', import.meta.url));

/** Build a RawPack from inline documents. Each entry becomes "<kind>.json". */
export function rawPack(
  documents: { kind: string; definitions: unknown[] }[],
  manifest: Record<string, unknown> = {},
): RawPack {
  const docs: Record<string, unknown> = {};
  documents.forEach((d, i) => (docs[`${i}-${d.kind}.json`] = d));
  return {
    manifest: {
      id: 'test.pack',
      version: '1.0.0',
      name: 'Test pack',
      engine: '^1.0.0',
      documents: Object.keys(docs),
      ...manifest,
    },
    documents: docs,
  };
}

/**
 * A second synthetic pack from another unrelated fictional domain (restoring
 * library books), used to prove two tenants can run different configurations.
 */
export function bookRestorationPack(version = '1.0.0'): RawPack {
  return rawPack(
    [
      {
        kind: 'EntityType',
        definitions: [
          { key: 'restoration-job', label: 'Restoration job', entityClass: 'project', code: 'RJ', naming: 'job-ref', workflow: 'job-flow' },
          {
            key: 'volume',
            label: 'Volume',
            entityClass: 'asset',
            code: 'VOL',
            naming: 'volume-ref',
            attributes: [
              { key: 'shelfmark', label: 'Shelfmark', dataType: 'text', isRequired: true },
              { key: 'leaves', label: 'Leaves', dataType: 'integer', validation: { min: 1 } },
            ],
          },
        ],
      },
      {
        kind: 'NamingScheme',
        definitions: [
          { key: 'job-ref', label: 'Job reference', template: 'RJ/{year}/{seq:2}', tokens: { year: { pattern: '\\d{4}' } } },
          { key: 'volume-ref', label: 'Volume reference', template: '{job.ref}.{seq}' },
        ],
      },
      {
        kind: 'Workflow',
        definitions: [
          {
            key: 'job-flow',
            label: 'Job flow',
            initialState: 'received',
            states: [
              { key: 'received', label: 'Received', category: 'not_started' },
              { key: 'repaired', label: 'Repaired', category: 'in_progress' },
              { key: 'returned', label: 'Returned', category: 'complete', terminal: true },
            ],
            transitions: [
              { key: 'repair', label: 'Repair', from: ['received'], to: 'repaired' },
              { key: 'return', label: 'Return', from: ['repaired'], to: 'returned' },
            ],
          },
        ],
      },
    ],
    { id: 'demo.book-restoration', version, name: 'Book restoration (synthetic demo)' },
  );
}
