import type { TenantContext } from "@platform/core";
import { RecordError, type Edge, type EntityRecord, type HistoryEvent } from "./model.js";

export interface RecordQuery {
  /** null selects records without a project. */
  readonly projectId?: string | null;
  readonly entityClass?: string;
  readonly types?: ReadonlySet<string>;
  readonly ids?: readonly string[];
}

export interface EdgeQuery {
  readonly sourceId?: string;
  readonly targetId?: string;
  readonly type?: string;
}

/**
 * Persistence port. Every call is tenant-scoped by ctx. The PostgreSQL
 * implementation maps to core.entity, core.relationship and
 * core.workflow_event under row-level security.
 */
export interface RecordStore {
  get(ctx: TenantContext, id: string): Promise<EntityRecord | undefined>;
  insert(ctx: TenantContext, record: EntityRecord): Promise<void>;
  /** Replace a record; fails with a conflict when the stored version is not expectedVersion. */
  update(ctx: TenantContext, record: EntityRecord, expectedVersion: number): Promise<void>;
  query(ctx: TenantContext, query: RecordQuery): Promise<EntityRecord[]>;
  findByReference(ctx: TenantContext, projectId: string | null, entityClass: string, reference: string): Promise<EntityRecord | undefined>;
  insertEdge(ctx: TenantContext, edge: Edge): Promise<void>;
  deleteEdge(ctx: TenantContext, id: string): Promise<void>;
  edges(ctx: TenantContext, query: EdgeQuery): Promise<Edge[]>;
  appendHistory(ctx: TenantContext, event: HistoryEvent): Promise<void>;
  history(ctx: TenantContext, recordId: string): Promise<HistoryEvent[]>;
}

interface TenantData {
  records: Map<string, EntityRecord>;
  edges: Map<string, Edge>;
  history: HistoryEvent[];
}

/** In-memory RecordStore with per-tenant partitions. For tests, demos and local runs. */
export class InMemoryRecordStore implements RecordStore {
  private readonly tenants = new Map<string, TenantData>();

  private data(ctx: TenantContext): TenantData {
    let d = this.tenants.get(ctx.tenantId);
    if (!d) {
      d = { records: new Map(), edges: new Map(), history: [] };
      this.tenants.set(ctx.tenantId, d);
    }
    return d;
  }

  async get(ctx: TenantContext, id: string): Promise<EntityRecord | undefined> {
    return this.data(ctx).records.get(id);
  }

  async insert(ctx: TenantContext, record: EntityRecord): Promise<void> {
    if (record.tenantId !== ctx.tenantId) throw new RecordError("invalid", "Record belongs to another tenant");
    const d = this.data(ctx);
    if (d.records.has(record.id)) throw new RecordError("conflict", `Record ${record.id} already exists`);
    if (await this.findByReference(ctx, record.projectId, record.entityClass, record.reference)) {
      throw new RecordError("conflict", `Reference "${record.reference}" is already used`);
    }
    d.records.set(record.id, record);
  }

  async update(ctx: TenantContext, record: EntityRecord, expectedVersion: number): Promise<void> {
    const d = this.data(ctx);
    const current = d.records.get(record.id);
    if (!current) throw new RecordError("not_found", `Record ${record.id} not found`);
    if (current.version !== expectedVersion) throw new RecordError("conflict", `Record ${record.id} was changed by someone else`);
    d.records.set(record.id, record);
  }

  async query(ctx: TenantContext, q: RecordQuery): Promise<EntityRecord[]> {
    const ids = q.ids ? new Set(q.ids) : undefined;
    return [...this.data(ctx).records.values()].filter(
      (r) =>
        (q.projectId === undefined || r.projectId === q.projectId) &&
        (q.entityClass === undefined || r.entityClass === q.entityClass) &&
        (q.types === undefined || q.types.has(r.type)) &&
        (ids === undefined || ids.has(r.id)),
    );
  }

  async findByReference(ctx: TenantContext, projectId: string | null, entityClass: string, reference: string): Promise<EntityRecord | undefined> {
    return [...this.data(ctx).records.values()].find(
      (r) => r.projectId === projectId && r.entityClass === entityClass && r.reference === reference,
    );
  }

  async insertEdge(ctx: TenantContext, edge: Edge): Promise<void> {
    const d = this.data(ctx);
    if ([...d.edges.values()].some((e) => e.type === edge.type && e.sourceId === edge.sourceId && e.targetId === edge.targetId)) {
      throw new RecordError("conflict", "That relationship already exists");
    }
    d.edges.set(edge.id, edge);
  }

  async deleteEdge(ctx: TenantContext, id: string): Promise<void> {
    if (!this.data(ctx).edges.delete(id)) throw new RecordError("not_found", `Relationship ${id} not found`);
  }

  async edges(ctx: TenantContext, q: EdgeQuery): Promise<Edge[]> {
    return [...this.data(ctx).edges.values()].filter(
      (e) =>
        (q.sourceId === undefined || e.sourceId === q.sourceId) &&
        (q.targetId === undefined || e.targetId === q.targetId) &&
        (q.type === undefined || e.type === q.type),
    );
  }

  async appendHistory(ctx: TenantContext, event: HistoryEvent): Promise<void> {
    this.data(ctx).history.push(event);
  }

  async history(ctx: TenantContext, recordId: string): Promise<HistoryEvent[]> {
    return this.data(ctx).history.filter((e) => e.recordId === recordId);
  }
}
