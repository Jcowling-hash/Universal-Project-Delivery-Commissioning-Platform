import { readFile, readdir, stat } from 'node:fs/promises';
import { join, posix, resolve, sep } from 'node:path';
import semver from 'semver';
import { parse as parseYaml } from 'yaml';
import { ENGINE_VERSION } from './version.js';
import { hasErrors, PackValidationError, type ValidationIssue } from './issues.js';
import { ConfigPack, deepFreeze, emptyStore } from './pack.js';
import { describeAjvErrors, schemaValidators } from './schemas.js';
import type { ConfigDocument, DefinitionKind, PackManifest } from './types.js';
import { crossValidate } from './validate.js';

export interface RawPack {
  manifest: unknown;
  /** Documents keyed by their path as listed in the manifest. Values are parsed JSON/YAML. */
  documents: Record<string, unknown>;
}

export interface LoadResult {
  /** Present when there are no errors. */
  pack?: ConfigPack;
  issues: ValidationIssue[];
}

export interface BuildOptions {
  /** Engine version to check the manifest's "engine" range against. */
  engineVersion?: string;
}

/**
 * Validate and assemble a pack from already-parsed content. Used by every source
 * (directory, database, blob store). Never throws on bad content: inspect `issues`.
 */
export function buildPack(raw: RawPack, options: BuildOptions = {}): LoadResult {
  const v = schemaValidators();
  const issues: ValidationIssue[] = [];

  if (!v.manifest(raw.manifest)) {
    for (const e of describeAjvErrors(v.manifest.errors)) {
      issues.push({ severity: 'error', code: 'schema.manifest', message: e.message, document: 'pack manifest', location: e.location });
    }
    return { issues };
  }
  const manifest = raw.manifest as PackManifest;
  const engineVersion = options.engineVersion ?? ENGINE_VERSION;
  if (!semver.validRange(manifest.engine)) {
    issues.push({ severity: 'error', code: 'manifest.engine_range', message: `Invalid engine range "${manifest.engine}"`, location: '/engine' });
  } else if (!semver.satisfies(engineVersion, manifest.engine, { includePrerelease: true })) {
    issues.push({
      severity: 'error',
      code: 'manifest.engine_incompatible',
      message: `Pack requires engine ${manifest.engine}; this engine is ${engineVersion}`,
      location: '/engine',
    });
  }

  const store = emptyStore();
  const listed = new Set(manifest.documents);
  for (const extra of Object.keys(raw.documents)) {
    if (!listed.has(extra)) issues.push({ severity: 'warning', code: 'manifest.unlisted_document', message: 'Document is not listed in the manifest and was ignored', document: extra });
  }

  for (const path of manifest.documents) {
    const doc = raw.documents[path];
    if (doc === undefined) {
      issues.push({ severity: 'error', code: 'manifest.missing_document', message: 'Listed document not found', document: path });
      continue;
    }
    if (!v.document(doc)) {
      for (const e of describeAjvErrors(v.document.errors)) {
        issues.push({ severity: 'error', code: 'schema.document', message: e.message, document: path, location: e.location });
      }
      continue;
    }
    const { kind, definitions } = doc as ConfigDocument;
    const validate = v.definition[kind];
    definitions.forEach((definition, index) => {
      const key = typeof (definition as { key?: unknown }).key === 'string' ? (definition as { key: string }).key : `#${index}`;
      if (!validate(definition)) {
        for (const e of describeAjvErrors(validate.errors)) {
          issues.push({
            severity: 'error',
            code: 'schema.definition',
            message: e.message,
            document: path,
            definition: `${kind}:${key}`,
            location: `/definitions/${index}${e.location === '/' ? '' : e.location}`,
          });
        }
        return;
      }
      const bucket = store[kind] as Map<string, { kind: DefinitionKind; definition: unknown; document: string }>;
      const prior = bucket.get(key);
      if (prior) {
        issues.push({
          severity: 'error',
          code: 'definition.duplicate_key',
          message: `${kind} "${key}" is already defined in ${prior.document}`,
          document: path,
          definition: `${kind}:${key}`,
        });
        return;
      }
      bucket.set(key, { kind, definition: deepFreeze(structuredClone(definition)), document: path });
    });
  }

  if (hasErrors(issues)) return { issues };
  const pack = new ConfigPack(structuredClone(manifest), store);
  issues.push(...crossValidate(pack));
  if (hasErrors(issues)) return { issues };
  return { pack, issues };
}

/** Like buildPack but throws PackValidationError when there are errors. */
export function buildPackOrThrow(raw: RawPack, options: BuildOptions = {}): ConfigPack {
  const result = buildPack(raw, options);
  if (!result.pack) {
    const m = raw.manifest as Partial<PackManifest> | undefined;
    throw new PackValidationError(`${m?.id ?? '?'}@${m?.version ?? '?'}`, result.issues);
  }
  return result.pack;
}

export const MANIFEST_FILES = ['pack.json', 'pack.yaml', 'pack.yml'] as const;

function parseByExtension(path: string, text: string): unknown {
  return /\.ya?ml$/i.test(path) ? parseYaml(text) : JSON.parse(text);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Read a pack directory (manifest plus listed documents) into a RawPack without validating it. */
export async function readPackDirectory(dir: string): Promise<{ raw: RawPack; issues: ValidationIssue[] }> {
  const root = resolve(dir);
  const issues: ValidationIssue[] = [];
  let manifestFile: string | undefined;
  for (const f of MANIFEST_FILES) {
    if (await exists(join(root, f))) {
      manifestFile = f;
      break;
    }
  }
  if (!manifestFile) {
    return { raw: { manifest: undefined, documents: {} }, issues: [{ severity: 'error', code: 'manifest.not_found', message: `No ${MANIFEST_FILES.join(' / ')} in ${root}` }] };
  }
  let manifest: unknown;
  try {
    manifest = parseByExtension(manifestFile, await readFile(join(root, manifestFile), 'utf8'));
  } catch (e) {
    return { raw: { manifest: undefined, documents: {} }, issues: [{ severity: 'error', code: 'parse.manifest', message: (e as Error).message, document: manifestFile }] };
  }
  const documents: Record<string, unknown> = {};
  const listed = (manifest as { documents?: unknown }).documents;
  if (Array.isArray(listed)) {
    for (const rel of listed) {
      if (typeof rel !== 'string') continue;
      const normal = posix.normalize(rel);
      const full = resolve(root, normal);
      if (normal.startsWith('..') || !(full === root || full.startsWith(root + sep))) {
        issues.push({ severity: 'error', code: 'manifest.path_escape', message: 'Document path leaves the pack directory', document: rel });
        continue;
      }
      try {
        documents[rel] = parseByExtension(rel, await readFile(full, 'utf8'));
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'manifest.missing_document' : 'parse.document';
        issues.push({ severity: 'error', code, message: (e as Error).message, document: rel });
      }
    }
  }
  return { raw: { manifest, documents }, issues };
}

export async function loadPackFromDirectory(dir: string, options: BuildOptions = {}): Promise<LoadResult> {
  const { raw, issues } = await readPackDirectory(dir);
  if (hasErrors(issues)) return { issues };
  const result = buildPack(raw, options);
  return { ...result, issues: [...issues, ...result.issues] };
}

/** Directories directly under `root` that contain a pack manifest. */
export async function findPackDirectories(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    for (const f of MANIFEST_FILES) {
      if (await exists(join(dir, f))) {
        out.push(dir);
        break;
      }
    }
  }
  return out.sort();
}
