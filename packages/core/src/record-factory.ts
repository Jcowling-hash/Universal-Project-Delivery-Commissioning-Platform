import type { ConfigProvider } from "./config-port.js";
import type { TenantContext } from "./context.js";
import type { ProjectId, RecordId } from "./ids.js";
import type { AttributeValue, PlatformRecord } from "./records.js";

export interface NewRecordInput {
  readonly projectId: ProjectId;
  readonly typeKey: string;
  readonly attributes?: Readonly<Record<string, AttributeValue>>;
  /** Values fed to the type's naming rule (tokens are defined by configuration). */
  readonly namingValues?: Readonly<Record<string, string>>;
  /** Used when the type has no naming rule. */
  readonly reference?: string;
}

/**
 * Creates records for one module, checking the type against configuration and
 * generating the reference from the configured naming rule. Persistence is the
 * caller's concern.
 */
export class RecordFactory {
  constructor(
    private readonly module: string,
    private readonly config: ConfigProvider,
    private readonly newId: () => RecordId,
  ) {}

  async create(ctx: TenantContext, input: NewRecordInput): Promise<PlatformRecord> {
    const type = await this.config.getType(ctx, this.module, input.typeKey);
    if (!type) {
      throw new Error(`Type '${input.typeKey}' is not configured for module '${this.module}'`);
    }
    const reference = type.namingRule
      ? await this.config.formatReference(ctx, type.namingRule, input.namingValues ?? {})
      : input.reference;
    if (!reference) {
      throw new Error(`Type '${type.key}' has no naming rule, so a reference must be supplied`);
    }
    return {
      id: this.newId(),
      tenantId: ctx.tenantId,
      projectId: input.projectId,
      module: this.module,
      typeKey: type.key,
      reference,
      attributes: input.attributes ?? {},
    };
  }
}
