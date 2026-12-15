import type { ModuleDescriptor, TenantContext } from "@platform/core";
import { RecordError, type CreateRecordInput, type Edge, type EntityRecord, type RecordService } from "@platform/records";

export const MODULE_KEY = "systems";
/** Entity class this module manages; configuration binds system types to it. */
export const ENTITY_CLASS = "system";

export const descriptor: ModuleDescriptor = {
  key: MODULE_KEY,
  displayName: "Systems",
  version: "0.1.0",
  configSections: ["EntityType", "NamingScheme", "Workflow", "RelationshipType", "Register"],
};

export type NewSystem = Omit<CreateRecordInput, "entityClass" | "projectId">;

export interface SystemNode {
  readonly record: EntityRecord;
  readonly members: readonly SystemNode[];
}

export interface SystemSummary {
  readonly system: EntityRecord;
  readonly members: number;
  /** Members by workflow state category; "none" for members without a workflow. */
  readonly byCategory: Readonly<Record<string, number>>;
  /** True when every member with a workflow is complete or cancelled. */
  readonly complete: boolean;
}

/**
 * Groups records into systems through a configured membership relationship
 * (member to system). Systems may contain systems; the relationship type
 * decides whether cycles are allowed.
 */
export class SystemsModule {
  constructor(private readonly records: RecordService) {}

  create(ctx: TenantContext, projectId: string, input: NewSystem): Promise<EntityRecord> {
    return this.records.create(ctx, { ...input, entityClass: ENTITY_CLASS, projectId });
  }

  list(ctx: TenantContext, projectId: string): Promise<EntityRecord[]> {
    return this.records.list(ctx, projectId, ENTITY_CLASS);
  }

  private async system(ctx: TenantContext, id: string): Promise<EntityRecord> {
    const r = await this.records.get(ctx, id);
    if (r.entityClass !== ENTITY_CLASS) throw new RecordError("invalid", `${r.reference} is not a system`);
    return r;
  }

  async addMember(ctx: TenantContext, systemId: string, memberId: string, relationship: string): Promise<Edge> {
    await this.system(ctx, systemId);
    return this.records.link(ctx, relationship, memberId, systemId);
  }

  async members(ctx: TenantContext, systemId: string, relationship: string): Promise<EntityRecord[]> {
    await this.system(ctx, systemId);
    const { incoming } = await this.records.related(ctx, systemId, relationship);
    return this.records.store.query(ctx, { ids: incoming.map((e) => e.sourceId) });
  }

  /** Systems a record belongs to. */
  async systemsOf(ctx: TenantContext, recordId: string, relationship: string): Promise<EntityRecord[]> {
    const { outgoing } = await this.records.related(ctx, recordId, relationship);
    return (await this.records.store.query(ctx, { ids: outgoing.map((e) => e.targetId) })).filter((r) => r.entityClass === ENTITY_CLASS);
  }

  /** The system and its members, recursing into member systems. */
  async tree(ctx: TenantContext, systemId: string, relationship: string, seen = new Set<string>()): Promise<SystemNode> {
    const record = await this.system(ctx, systemId);
    seen.add(systemId);
    const members: SystemNode[] = [];
    for (const m of await this.members(ctx, systemId, relationship)) {
      if (m.entityClass === ENTITY_CLASS && !seen.has(m.id)) members.push(await this.tree(ctx, m.id, relationship, seen));
      else members.push({ record: m, members: [] });
    }
    return { record, members };
  }

  /** Progress of a system's direct and nested members by workflow state category. */
  async summary(ctx: TenantContext, systemId: string, relationship: string): Promise<SystemSummary> {
    const tree = await this.tree(ctx, systemId, relationship);
    const flat: EntityRecord[] = [];
    const walk = (n: SystemNode) => n.members.forEach((m) => (flat.push(m.record), walk(m)));
    walk(tree);
    const byCategory: Record<string, number> = {};
    for (const m of flat) {
      let category = "none";
      if (m.state) category = (await this.records.typeOf(ctx, m.type)).pack.workflowFor(m.type)?.state(m.state).category ?? "none";
      byCategory[category] = (byCategory[category] ?? 0) + 1;
    }
    const withWorkflow = flat.filter((m) => m.state).length;
    const done = (byCategory.complete ?? 0) + (byCategory.cancelled ?? 0);
    return { system: tree.record, members: flat.length, byCategory, complete: withWorkflow > 0 && done === withWorkflow };
  }
}
