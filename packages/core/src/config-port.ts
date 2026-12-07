import type { TenantContext } from "./context.js";

/** A type definition supplied by configuration, e.g. an asset classification or document type. */
export interface ConfiguredType {
  readonly key: string;
  readonly label: string;
  /** Naming rule key used to generate references for records of this type. */
  readonly namingRule?: string;
  /** JSON Schema (2020-12) describing allowed attributes. */
  readonly attributeSchema?: Readonly<Record<string, unknown>>;
}

/**
 * Port the configuration engine implements. Modules depend on this interface,
 * never on a concrete engine, so any business can supply its own configuration.
 */
export interface ConfigProvider {
  listTypes(ctx: TenantContext, module: string): Promise<readonly ConfiguredType[]>;
  getType(ctx: TenantContext, module: string, key: string): Promise<ConfiguredType | undefined>;
  formatReference(ctx: TenantContext, ruleKey: string, values: Readonly<Record<string, string>>): Promise<string>;
}
