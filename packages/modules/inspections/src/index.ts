import { evaluateInspection, type InspectionResult, type InspectionTemplateDef } from "@platform/config-engine";
import type { ModuleDescriptor, TenantContext } from "@platform/core";
import { RecordError, type EntityRecord, type FactProvider, type RecordService } from "@platform/records";

export const MODULE_KEY = "inspections";
/** Entity class this module manages; configuration binds inspection types to it. */
export const ENTITY_CLASS = "inspection";

export const descriptor: ModuleDescriptor = {
  key: MODULE_KEY,
  displayName: "Inspections",
  version: "0.1.0",
  configSections: ["EntityType", "InspectionTemplate", "NamingScheme", "Workflow", "Register"],
};

export interface StartInspectionInput {
  readonly template: string;
  /** Record being inspected. */
  readonly targetId: string;
  /** Inspection entity type; defaults to the only concrete inspection type configured. */
  readonly type?: string;
  readonly name?: string;
  readonly naming?: Readonly<Record<string, unknown>>;
}

/** Facts an inspection record carries. */
export interface InspectionFacts {
  readonly responses: Readonly<Record<string, unknown>>;
  readonly outcome: InspectionResult["outcome"];
  readonly counts: InspectionResult["counts"];
  readonly items: InspectionResult["items"];
}

/**
 * Runs configured inspection templates against records. An inspection is a
 * record of class "inspection" with "template" and "target" attributes; its
 * responses and scored outcome are kept as facts, and its workflow governs
 * submission and review.
 */
export class InspectionsModule {
  constructor(private readonly records: RecordService) {}

  async template(ctx: TenantContext, key: string): Promise<InspectionTemplateDef> {
    const def = (await this.records.tenantConfig(ctx)).find("InspectionTemplate", key);
    if (!def) throw new RecordError("invalid", `Inspection template "${key}" is not configured`);
    return def;
  }

  /** Templates configured for a record's type (inherited). */
  async templatesFor(ctx: TenantContext, recordId: string): Promise<string[]> {
    const target = await this.records.get(ctx, recordId);
    const { pack } = await this.records.typeOf(ctx, target.type);
    return pack.inherited(target.type, "inspections") ?? [];
  }

  private async inspectionType(ctx: TenantContext, requested?: string): Promise<string> {
    if (requested) return requested;
    const config = await this.records.tenantConfig(ctx);
    const types = config.list("EntityType").filter((t) => t.entityClass === ENTITY_CLASS && !t.abstract);
    if (types.length !== 1) throw new RecordError("invalid", `Choose an inspection type (${types.length} configured)`);
    return types[0]!.key;
  }

  async start(ctx: TenantContext, input: StartInspectionInput): Promise<EntityRecord> {
    const target = await this.records.get(ctx, input.targetId);
    if (!target.projectId) throw new RecordError("invalid", "Only project records can be inspected");
    const template = await this.template(ctx, input.template);
    const allowed = await this.templatesFor(ctx, target.id);
    if (allowed.length && !allowed.includes(template.key)) {
      throw new RecordError("invalid", `Template "${template.key}" is not configured for ${target.type}`);
    }
    const initial = evaluateInspection(template, {});
    const facts: InspectionFacts = { responses: {}, outcome: initial.outcome, counts: initial.counts, items: initial.items };
    return this.records.create(ctx, {
      entityClass: ENTITY_CLASS,
      type: await this.inspectionType(ctx, input.type),
      projectId: target.projectId,
      ...(input.name ? { name: input.name } : {}),
      attributes: { template: template.key, target: target.id },
      naming: { target: { ref: target.reference, id: target.id, type: target.type }, template: { key: template.key }, ...(input.naming ?? {}) },
      facts: { ...facts },
    });
  }

  /** Record responses (item key to value; null clears) and re-score. Refused in terminal states. */
  async respond(ctx: TenantContext, inspectionId: string, responses: Readonly<Record<string, unknown>>): Promise<EntityRecord> {
    const record = await this.records.get(ctx, inspectionId);
    if (record.entityClass !== ENTITY_CLASS) throw new RecordError("invalid", `${record.reference} is not an inspection`);
    if (record.state) {
      const machine = (await this.records.typeOf(ctx, record.type)).pack.workflowFor(record.type);
      const state = machine?.state(record.state);
      if (machine?.isTerminal(record.state) || state?.category === "complete") {
        throw new RecordError("refused", `${record.reference} is ${state?.label ?? record.state} and can no longer change`);
      }
    }
    const template = await this.template(ctx, String(record.attributes.template));
    const known = new Set(template.sections.flatMap((s) => s.items.map((i) => i.key)));
    const unknown = Object.keys(responses).filter((k) => !known.has(k));
    if (unknown.length) throw new RecordError("invalid", "Unknown inspection items", unknown);
    const merged: Record<string, unknown> = { ...((record.facts.responses as Record<string, unknown>) ?? {}) };
    for (const [k, v] of Object.entries(responses)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    const result = evaluateInspection(template, merged);
    const facts: InspectionFacts = { responses: merged, outcome: result.outcome, counts: result.counts, items: result.items };
    return this.records.setFacts(ctx, inspectionId, { ...facts });
  }

  /** Inspections whose target is the record, oldest first. */
  async forTarget(ctx: TenantContext, recordId: string): Promise<EntityRecord[]> {
    const target = await this.records.get(ctx, recordId);
    if (!target.projectId) return [];
    return (await this.records.list(ctx, target.projectId, ENTITY_CLASS))
      .filter((r) => r.attributes.target === recordId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.reference.localeCompare(b.reference));
  }
}

/**
 * Fact "inspection_outcome" on inspected records: the outcome of the most
 * recent inspection of the record that reached a complete workflow state
 * (or "none"). Workflow conditions such as "record.inspection_outcome equals
 * pass" read it.
 */
export function inspectionOutcomeFact(): FactProvider {
  return async (ctx, record, service) => {
    if (record.entityClass === ENTITY_CLASS || !record.projectId) return {};
    const inspections = (await service.list(ctx, record.projectId, ENTITY_CLASS)).filter((r) => r.attributes.target === record.id);
    let latest: EntityRecord | undefined;
    for (const i of inspections) {
      if (!i.state) continue;
      const category = (await service.typeOf(ctx, i.type)).pack.workflowFor(i.type)?.state(i.state).category;
      if (category === "complete" && (!latest || i.updatedAt >= latest.updatedAt)) latest = i;
    }
    return { inspection_outcome: latest ? latest.facts.outcome : "none" };
  };
}
