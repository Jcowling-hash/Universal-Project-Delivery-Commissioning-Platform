import type { ConfigProvider, ConfiguredType, TenantContext } from '@platform/core';
import type { TenantConfig, TenantConfigResolver } from './registry.js';
import { InMemorySequenceAllocator, NamingError, type SequenceAllocator } from './naming/scheme.js';
import type { EntityTypeDef } from './types.js';

/** ConfiguredType plus the inheritance details the engine knows about. */
export interface ConfiguredTypeView extends ConfiguredType {
  readonly entityClass: string;
  readonly parentKey?: string;
  readonly abstract: boolean;
}

export interface EngineConfigProviderOptions {
  /** Allocates {seq} values. Defaults to an in-memory allocator (tests and demos only). */
  sequences?: SequenceAllocator;
  /** Business within the tenant, when bindings differ per business. */
  businessIdOf?: (ctx: TenantContext) => string | null | undefined;
}

/** Turn flat token values ({"project.code": "P1"}) into a nested context object. */
export function expandTokenValues(values: Readonly<Record<string, string>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(values)) {
    const parts = path.split('.');
    let node = out;
    parts.forEach((part, i) => {
      if (i === parts.length - 1) node[part] = value;
      else {
        if (typeof node[part] !== 'object' || node[part] === null) node[part] = {};
        node = node[part] as Record<string, unknown>;
      }
    });
  }
  return out;
}

/**
 * ConfigProvider (from @platform/core) backed by config packs. When
 * ctx.configVersions is non-empty it selects the packs; otherwise the stored
 * binding for the tenant (and business, if businessIdOf is set) is used.
 */
export class EngineConfigProvider implements ConfigProvider {
  private readonly sequences: SequenceAllocator;

  constructor(
    private readonly resolver: TenantConfigResolver,
    private readonly options: EngineConfigProviderOptions = {},
  ) {
    this.sequences = options.sequences ?? new InMemorySequenceAllocator();
  }

  async configFor(ctx: TenantContext): Promise<TenantConfig> {
    const scope = { tenantId: ctx.tenantId, businessId: this.options.businessIdOf?.(ctx) ?? null };
    if (ctx.configVersions && Object.keys(ctx.configVersions).length > 0) {
      return this.resolver.forSelection(scope, ctx.configVersions);
    }
    return this.resolver.forScope(scope);
  }

  private view(config: TenantConfig, def: EntityTypeDef): ConfiguredTypeView {
    const pack = config.packFor('EntityType', def.key)!;
    const view: { -readonly [K in keyof ConfiguredTypeView]: ConfiguredTypeView[K] } = {
      key: def.key,
      label: def.label,
      entityClass: def.entityClass,
      abstract: def.abstract ?? false,
      attributeSchema: pack.attributeSchema(def.key),
    };
    const naming = pack.inherited(def.key, 'naming');
    if (naming) view.namingRule = naming;
    if (def.parent) view.parentKey = def.parent;
    return view;
  }

  async listTypes(ctx: TenantContext, module: string): Promise<readonly ConfiguredTypeView[]> {
    const config = await this.configFor(ctx);
    return config
      .list('EntityType')
      .filter((t) => t.entityClass === module)
      .map((t) => this.view(config, t));
  }

  async getType(ctx: TenantContext, module: string, key: string): Promise<ConfiguredTypeView | undefined> {
    const config = await this.configFor(ctx);
    const def = config.find('EntityType', key);
    return def && def.entityClass === module ? this.view(config, def) : undefined;
  }

  /**
   * Render a reference with a naming scheme. Values are keyed by token path.
   * When the template uses {seq} and no "seq" value is supplied, one is allocated.
   */
  async formatReference(ctx: TenantContext, ruleKey: string, values: Readonly<Record<string, string>>): Promise<string> {
    const config = await this.configFor(ctx);
    const scheme = config.naming(ruleKey);
    if (scheme.mode !== 'generate') {
      throw new NamingError(`Naming scheme "${ruleKey}" is in ${scheme.mode} mode: names are supplied, not generated`);
    }
    const { seq, ...rest } = values;
    const context = expandTokenValues(rest);
    if (seq !== undefined) return scheme.render(context, Number(seq));
    if (!scheme.usesSequence) return scheme.render(context);
    // Prefix the scope with the tenant so counters never leak across tenants.
    const tenantAllocator: SequenceAllocator = {
      next: (scopeKey, start) => this.sequences.next(`${ctx.tenantId}|${scopeKey}`, start),
    };
    return scheme.generate(context, tenantAllocator);
  }
}
