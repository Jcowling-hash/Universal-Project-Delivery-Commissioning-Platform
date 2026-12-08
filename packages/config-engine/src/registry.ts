import semver from 'semver';
import { buildPackOrThrow, findPackDirectories, loadPackFromDirectory, type BuildOptions } from './loader.js';
import { PackValidationError } from './issues.js';
import type { ConfigPack } from './pack.js';
import { DEFINITION_KINDS, type DefinitionByKind, type DefinitionKind } from './types.js';
import type { CompiledNamingScheme } from './naming/scheme.js';
import type { WorkflowMachine } from './workflow/machine.js';

/** Holds every loaded pack version. id@version is immutable once registered. */
export class PackRegistry {
  private readonly packs = new Map<string, Map<string, ConfigPack>>();

  register(pack: ConfigPack): ConfigPack {
    const versions = this.packs.get(pack.id) ?? new Map<string, ConfigPack>();
    const existing = versions.get(pack.version);
    if (existing) {
      if (existing.checksum !== pack.checksum) {
        throw new Error(`${pack.ref} is already registered with different content (checksum ${existing.checksum.slice(0, 12)}). Bump the version.`);
      }
      return existing;
    }
    versions.set(pack.version, pack);
    this.packs.set(pack.id, versions);
    return pack;
  }

  get(id: string, version: string): ConfigPack {
    const p = this.packs.get(id)?.get(version);
    if (!p) throw new Error(`Pack ${id}@${version} is not registered`);
    return p;
  }

  has(id: string, version: string): boolean {
    return this.packs.get(id)?.has(version) ?? false;
  }

  ids(): string[] {
    return [...this.packs.keys()].sort();
  }

  versions(id: string): string[] {
    return semver.sort([...(this.packs.get(id)?.keys() ?? [])]);
  }

  /** Highest registered version satisfying a semver range (exact versions are ranges too). */
  resolve(id: string, range: string): ConfigPack {
    const version = semver.maxSatisfying(this.versions(id), range);
    if (!version) throw new Error(`No registered version of ${id} satisfies "${range}"`);
    return this.get(id, version);
  }

  /** Load and register every pack directory directly under `root`. Throws on the first invalid pack. */
  async loadDirectory(root: string, options: BuildOptions = {}): Promise<ConfigPack[]> {
    const out: ConfigPack[] = [];
    for (const dir of await findPackDirectories(root)) {
      const result = await loadPackFromDirectory(dir, options);
      if (!result.pack) throw new PackValidationError(dir, result.issues);
      out.push(this.register(result.pack));
    }
    return out;
  }

  /** Build from parsed content (e.g. rows read from a database) and register. */
  registerRaw(raw: Parameters<typeof buildPackOrThrow>[0], options: BuildOptions = {}): ConfigPack {
    return this.register(buildPackOrThrow(raw, options));
  }
}

/** Scope a binding applies to. A null/absent businessId binds tenant-wide. */
export interface ConfigScope {
  tenantId: string;
  businessId?: string | null;
}

/** Pack versions selected for a scope: pack id to exact version. */
export type PackSelection = Readonly<Record<string, string>>;

/** Persistence for scope-to-pack bindings. Swap the in-memory store for a database-backed one. */
export interface BindingStore {
  get(scope: ConfigScope): Promise<PackSelection | undefined> | PackSelection | undefined;
  set(scope: ConfigScope, selection: PackSelection): Promise<void> | void;
}

const scopeKey = (s: ConfigScope) => `${s.tenantId}::${s.businessId ?? ''}`;

export class InMemoryBindingStore implements BindingStore {
  private readonly map = new Map<string, PackSelection>();
  get(scope: ConfigScope): PackSelection | undefined {
    return this.map.get(scopeKey(scope));
  }
  set(scope: ConfigScope, selection: PackSelection): void {
    this.map.set(scopeKey(scope), { ...selection });
  }
}

/**
 * The configuration visible to one tenant/business: one or more packs whose
 * definition keys must not collide. Lookups search packs in selection order.
 */
export class TenantConfig {
  constructor(
    readonly scope: ConfigScope,
    readonly packs: readonly ConfigPack[],
  ) {
    const owner = new Map<string, string>();
    for (const pack of packs) {
      for (const kind of DEFINITION_KINDS) {
        for (const def of pack.list(kind)) {
          const id = `${kind}:${def.key}`;
          const prior = owner.get(id);
          if (prior) throw new Error(`${id} is defined by both ${prior} and ${pack.ref}; packs bound to one scope must not overlap`);
          owner.set(id, pack.ref);
        }
      }
    }
  }

  /** Pack id to version, in the shape TenantContext.configVersions expects. */
  get versions(): Record<string, string> {
    return Object.fromEntries(this.packs.map((p) => [p.id, p.version]));
  }

  packFor(kind: DefinitionKind, key: string): ConfigPack | undefined {
    return this.packs.find((p) => p.has(kind, key));
  }

  find<K extends DefinitionKind>(kind: K, key: string): DefinitionByKind[K] | undefined {
    return this.packFor(kind, key)?.find(kind, key);
  }

  get<K extends DefinitionKind>(kind: K, key: string): DefinitionByKind[K] {
    const pack = this.packFor(kind, key);
    if (!pack) throw new Error(`No ${kind} "${key}" configured for tenant ${this.scope.tenantId}`);
    return pack.get(kind, key);
  }

  list<K extends DefinitionKind>(kind: K): DefinitionByKind[K][] {
    return this.packs.flatMap((p) => p.list(kind));
  }

  naming(key: string): CompiledNamingScheme {
    const pack = this.packFor('NamingScheme', key);
    if (!pack) throw new Error(`No NamingScheme "${key}" configured for tenant ${this.scope.tenantId}`);
    return pack.naming(key);
  }

  workflow(key: string): WorkflowMachine {
    const pack = this.packFor('Workflow', key);
    if (!pack) throw new Error(`No Workflow "${key}" configured for tenant ${this.scope.tenantId}`);
    return pack.workflow(key);
  }
}

/**
 * Resolves which packs a tenant (and optionally a business within it) uses,
 * falling back from the business binding to the tenant-wide binding.
 */
export class TenantConfigResolver {
  private readonly cache = new Map<string, TenantConfig>();

  constructor(
    readonly registry: PackRegistry,
    readonly bindings: BindingStore = new InMemoryBindingStore(),
  ) {}

  /**
   * Pin a scope to packs. Ranges are resolved to exact versions now, so later
   * pack releases never change a tenant's configuration silently.
   */
  async bind(scope: ConfigScope, selection: Readonly<Record<string, string>>): Promise<PackSelection> {
    const exact = Object.fromEntries(Object.entries(selection).map(([id, range]) => [id, this.registry.resolve(id, range).version]));
    // Validate the combination before persisting it.
    new TenantConfig(scope, Object.entries(exact).map(([id, v]) => this.registry.get(id, v)));
    await this.bindings.set(scope, exact);
    this.cache.delete(scopeKey(scope));
    return exact;
  }

  async selectionFor(scope: ConfigScope): Promise<PackSelection | undefined> {
    if (scope.businessId) {
      const own = await this.bindings.get(scope);
      if (own) return own;
    }
    return this.bindings.get({ tenantId: scope.tenantId, businessId: null });
  }

  async forScope(scope: ConfigScope): Promise<TenantConfig> {
    const selection = await this.selectionFor(scope);
    if (!selection) throw new Error(`No configuration bound for tenant ${scope.tenantId}${scope.businessId ? ` / business ${scope.businessId}` : ''}`);
    return this.forSelection(scope, selection);
  }

  /** Build (or reuse) a TenantConfig for explicit versions, e.g. TenantContext.configVersions. */
  forSelection(scope: ConfigScope, selection: PackSelection): TenantConfig {
    const cacheKey = `${scopeKey(scope)}::${Object.entries(selection).sort().map(([k, v]) => `${k}@${v}`).join(',')}`;
    let config = this.cache.get(cacheKey);
    if (!config) {
      config = new TenantConfig(scope, Object.entries(selection).map(([id, v]) => this.registry.get(id, v)));
      this.cache.set(cacheKey, config);
    }
    return config;
  }
}
