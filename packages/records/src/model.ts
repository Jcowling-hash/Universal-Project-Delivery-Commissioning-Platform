/**
 * Runtime records. Every module stores its items as EntityRecords whose type,
 * attributes, reference format and workflow come from configuration. Mirrors
 * core.entity / core.relationship / core.workflow_event in the database.
 */
export interface EntityRecord {
  readonly id: string;
  readonly tenantId: string;
  /** Owning project; null for project records themselves and business-level records. */
  readonly projectId: string | null;
  /** Module binding (project, asset, system, document, inspection, ...). */
  readonly entityClass: string;
  /** Configured EntityType key. */
  readonly type: string;
  /** Identifier produced or accepted by the type's naming scheme. */
  readonly reference: string;
  readonly name: string;
  /** Current workflow state, when the type has a workflow. */
  readonly state?: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  /** Taxonomy key to term key. */
  readonly classifications: Readonly<Record<string, string>>;
  /** Values owned by modules (e.g. an inspection outcome or revision list), not user attributes. */
  readonly facts: Readonly<Record<string, unknown>>;
  readonly version: number;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface Edge {
  readonly id: string;
  readonly tenantId: string;
  readonly type: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly createdBy: string;
}

export type HistoryKind = "created" | "updated" | "transitioned" | "linked" | "unlinked" | "facts";

export interface HistoryEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly recordId: string;
  readonly kind: HistoryKind;
  readonly at: string;
  readonly actor: string;
  readonly from?: string;
  readonly to?: string;
  readonly transition?: string;
  readonly comment?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

/** Flat view of a record that conditions, registers and naming read. Facts are spread at the top level. */
export function recordView(record: EntityRecord, computed: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    ...record.facts,
    ...computed,
    id: record.id,
    projectId: record.projectId,
    entityClass: record.entityClass,
    type: record.type,
    reference: record.reference,
    name: record.name,
    state: record.state,
    attributes: record.attributes,
    classifications: record.classifications,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class RecordError extends Error {
  constructor(
    readonly code: "not_found" | "invalid" | "conflict" | "refused",
    message: string,
    readonly details: readonly string[] = [],
  ) {
    super(details.length ? `${message}: ${details.join("; ")}` : message);
    this.name = "RecordError";
  }
}
