import type { ConfigProvider, ConfiguredType } from "./config-port.js";
import type { TenantContext } from "./context.js";
import { asId } from "./ids.js";

/** Synthetic tenant context for tests and demos. */
export function syntheticContext(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: asId<"tenant">("tenant-demo"),
    organisationId: asId<"organisation">("org-demo"),
    actorId: "actor-demo",
    configVersions: {},
    ...overrides,
  };
}

/**
 * In-memory ConfigProvider for tests. Naming rules are "{token}" templates,
 * a stand-in until the configuration engine is wired in.
 */
export function inMemoryConfig(
  types: Readonly<Record<string, readonly ConfiguredType[]>>,
  namingRules: Readonly<Record<string, string>> = {},
): ConfigProvider {
  return {
    listTypes: async (_ctx, module) => types[module] ?? [],
    getType: async (_ctx, module, key) => (types[module] ?? []).find((t) => t.key === key),
    formatReference: async (_ctx, ruleKey, values) => {
      const template = namingRules[ruleKey];
      if (template === undefined) throw new Error(`Naming rule '${ruleKey}' is not configured`);
      return template.replace(/\{(\w+)\}/g, (_m, token: string) => {
        const value = values[token];
        if (value === undefined) throw new Error(`Missing naming value '${token}'`);
        return value;
      });
    },
  };
}
