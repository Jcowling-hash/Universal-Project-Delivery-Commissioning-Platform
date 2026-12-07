import type { ProjectId, RecordId, TenantId } from "./ids.js";

/** Attribute values allowed on configurable records. Shape is defined by configuration, not code. */
export type AttributeValue = string | number | boolean | null | readonly AttributeValue[] | { readonly [key: string]: AttributeValue };

/**
 * A configurable record. Modules store their items (assets, systems, documents,
 * inspections and anything a configuration pack defines) as typed records whose
 * type key, attributes and identifier format come from configuration.
 */
export interface PlatformRecord {
  readonly id: RecordId;
  readonly tenantId: TenantId;
  readonly projectId: ProjectId;
  /** Which module owns the record, e.g. "assets". */
  readonly module: string;
  /** Configured type key, e.g. a classification code defined in a config pack. */
  readonly typeKey: string;
  /** Human-facing identifier produced by the configured naming rule. */
  readonly reference: string;
  readonly attributes: Readonly<Record<string, AttributeValue>>;
}

/** A directed, typed link between two records. Relationship types are configured. */
export interface RecordLink {
  readonly tenantId: TenantId;
  readonly fromId: RecordId;
  readonly toId: RecordId;
  readonly linkType: string;
}
