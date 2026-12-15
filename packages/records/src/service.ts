import { randomUUID } from "node:crypto";
import {
  expandTokenValues,
  InMemorySequenceAllocator,
  NamingError,
  projectRegister,
  type ConfigPack,
  type EngineConfigProvider,
  type EntityTypeDef,
  type RegisterView,
  type SequenceAllocator,
  type TenantConfig,
  type TransitionOption,
} from "@platform/config-engine";
import type { TenantContext } from "@platform/core";
import { recordView, RecordError, type Edge, type EntityRecord, type HistoryEvent } from "./model.js";
import type { RecordStore } from "./store.js";

/**
 * Computes derived values a record's workflow conditions and registers can
 * read (as "record.<key>"), e.g. counts over related records. Modules register
 * providers; the service evaluates them at transition and register time.
 */
export type FactProvider = (ctx: TenantContext, record: EntityRecord, service: RecordService) => Promise<Record<string, unknown>>;

export interface RecordServiceOptions {
  sequences?: SequenceAllocator;
  now?: () => Date;
  newId?: () => string;
  factProviders?: FactProvider[];
}

export interface CreateRecordInput {
  readonly entityClass: string;
  readonly type: string;
  /** Owning project id; omit for project records. */
  readonly projectId?: string;
  /** Display name; defaults to the reference. */
  readonly name?: string;
  /** Supplied reference: required when the type's naming scheme is validate/preserve or there is no scheme. */
  readonly reference?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  /** Taxonomy key to term key, added to the type's own classifications. */
  readonly classifications?: Readonly<Record<string, string>>;
  /** Extra naming context, nested or as dotted keys ({"area.code": "X"}). */
  readonly naming?: Readonly<Record<string, unknown>>;
  readonly facts?: Readonly<Record<string, unknown>>;
}

export interface TransitionInput {
  readonly comment?: string;
}

const iso = (d: Date) => d.toISOString();

function mergeNaming(base: Record<string, unknown>, extra: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  if (!extra) return base;
  const flat: Record<string, string> = {};
  const nested: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(extra)) {
    if (k.includes(".") && (typeof v === "string" || typeof v === "number")) flat[k] = String(v);
    else nested[k] = v;
  }
  const out: Record<string, unknown> = { ...base };
  const deepMerge = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(source)) {
      if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object") {
        target[k] = { ...(target[k] as Record<string, unknown>) };
        deepMerge(target[k] as Record<string, unknown>, v as Record<string, unknown>);
      } else target[k] = v;
    }
  };
  deepMerge(out, nested);
  deepMerge(out, expandTokenValues(flat));
  return out;
}

/**
 * The record runtime every module uses. It reads the tenant's configuration
 * for each call, so the same code serves any business.
 */
export class RecordService {
  private readonly sequences: SequenceAllocator;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly factProviders: FactProvider[];

  constructor(
    readonly config: EngineConfigProvider,
    readonly store: RecordStore,
    options: RecordServiceOptions = {},
  ) {
    this.sequences = options.sequences ?? new InMemorySequenceAllocator();
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
    this.factProviders = [...(options.factProviders ?? [])];
  }

  addFactProvider(provider: FactProvider): void {
    this.factProviders.push(provider);
  }

  // ---- Configuration helpers ------------------------------------------------

  async tenantConfig(ctx: TenantContext): Promise<TenantConfig> {
    return this.config.configFor(ctx);
  }

  /** The type definition and the pack that owns it. */
  async typeOf(ctx: TenantContext, typeKey: string): Promise<{ def: EntityTypeDef; pack: ConfigPack }> {
    const config = await this.tenantConfig(ctx);
    const pack = config.packFor("EntityType", typeKey);
    if (!pack) throw new RecordError("invalid", `Type "${typeKey}" is not configured`);
    return { def: pack.get("EntityType", typeKey), pack };
  }

  // ---- Reads ----------------------------------------------------------------

  async get(ctx: TenantContext, id: string): Promise<EntityRecord> {
    const r = await this.store.get(ctx, id);
    if (!r) throw new RecordError("not_found", `Record ${id} not found`);
    return r;
  }

  async list(ctx: TenantContext, projectId: string, entityClass?: string): Promise<EntityRecord[]> {
    return this.store.query(ctx, { projectId, ...(entityClass ? { entityClass } : {}) });
  }

  async history(ctx: TenantContext, id: string): Promise<HistoryEvent[]> {
    return this.store.history(ctx, id);
  }

  async computedFacts(ctx: TenantContext, record: EntityRecord): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const p of this.factProviders) Object.assign(out, await p(ctx, record, this));
    return out;
  }

  async view(ctx: TenantContext, record: EntityRecord): Promise<Record<string, unknown>> {
    return recordView(record, await this.computedFacts(ctx, record));
  }

  // ---- Create ---------------------------------------------------------------

  async create(ctx: TenantContext, input: CreateRecordInput): Promise<EntityRecord> {
    const { def, pack } = await this.typeOf(ctx, input.type);
    if (def.entityClass !== input.entityClass) {
      throw new RecordError("invalid", `Type "${def.key}" belongs to "${def.entityClass}", not "${input.entityClass}"`);
    }
    if (def.abstract) throw new RecordError("invalid", `Type "${def.key}" is abstract`);

    let project: EntityRecord | undefined;
    if (input.entityClass === "project") {
      if (input.projectId) throw new RecordError("invalid", "A project record cannot belong to a project");
    } else {
      if (!input.projectId) throw new RecordError("invalid", "projectId is required");
      project = await this.get(ctx, input.projectId);
      if (project.entityClass !== "project") throw new RecordError("invalid", `${input.projectId} is not a project`);
      await this.checkAllowedChild(ctx, project, def, pack);
    }

    const attributes = this.withDefaults(pack, def.key, input.attributes ?? {});
    await this.checkAttributes(ctx, pack, def.key, attributes);
    const classifications = this.classify(pack, def.key, input.classifications ?? {});

    const reference = await this.reference(ctx, pack, def, input, project, attributes);
    const workflow = pack.workflowFor(def.key);
    const at = iso(this.now());
    const record: EntityRecord = {
      id: this.newId(),
      tenantId: ctx.tenantId,
      projectId: project?.id ?? null,
      entityClass: def.entityClass,
      type: def.key,
      reference,
      name: input.name?.trim() || reference,
      ...(workflow ? { state: workflow.initialState.key } : {}),
      attributes,
      classifications,
      facts: { ...(input.facts ?? {}) },
      version: 1,
      createdAt: at,
      createdBy: ctx.actorId,
      updatedAt: at,
      updatedBy: ctx.actorId,
    };
    await this.store.insert(ctx, record);
    await this.event(ctx, record.id, "created", { ...(record.state ? { to: record.state } : {}) });
    return record;
  }

  private async checkAllowedChild(ctx: TenantContext, project: EntityRecord, def: EntityTypeDef, pack: ConfigPack): Promise<void> {
    const { pack: projectPack } = await this.typeOf(ctx, project.type);
    const allowed = projectPack.inherited(project.type, "allowedChildren");
    if (!allowed) return;
    const lineage = pack.lineage(def.key).map((t) => t.key);
    if (!allowed.some((a) => lineage.includes(a))) {
      throw new RecordError("invalid", `Type "${def.key}" is not allowed in projects of type "${project.type}"`);
    }
  }

  private withDefaults(pack: ConfigPack, typeKey: string, attributes: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...attributes };
    for (const a of pack.effectiveAttributes(typeKey)) {
      if (a.default !== undefined && out[a.key] === undefined) out[a.key] = a.default;
    }
    return out;
  }

  /** Shape-only validation (ADR 0004) plus reference targets: they must exist and be of the declared class. */
  private async checkAttributes(ctx: TenantContext, pack: ConfigPack, typeKey: string, attributes: Record<string, unknown>): Promise<void> {
    const result = pack.validateAttributes(typeKey, attributes);
    if (!result.valid) throw new RecordError("invalid", "Invalid attributes", result.errors.map((e) => `${e.location || "/"} ${e.message}`));
    const problems: string[] = [];
    for (const a of pack.effectiveAttributes(typeKey)) {
      if (a.dataType !== "reference") continue;
      const raw = attributes[a.key];
      const ids = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
      for (const id of ids) {
        const target = await this.store.get(ctx, String(id));
        if (!target) problems.push(`${a.label}: record ${String(id)} not found`);
        else if (a.referenceTo && target.entityClass !== a.referenceTo && target.type !== a.referenceTo) {
          problems.push(`${a.label}: ${target.reference} is a ${target.entityClass}, expected ${a.referenceTo}`);
        }
      }
    }
    if (problems.length) throw new RecordError("invalid", "Invalid references", problems);
  }

  private classify(pack: ConfigPack, typeKey: string, supplied: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const t of [...pack.lineage(typeKey)].reverse()) Object.assign(out, t.classifications ?? {});
    Object.assign(out, supplied);
    const problems: string[] = [];
    for (const [taxonomy, term] of Object.entries(out)) {
      if (!pack.has("Taxonomy", taxonomy)) {
        problems.push(`unknown taxonomy "${taxonomy}"`);
        continue;
      }
      const flat = pack.terms(taxonomy).get(term);
      if (!flat) problems.push(`taxonomy "${taxonomy}" has no term "${term}"`);
      else if (flat.term.selectable === false) problems.push(`term "${term}" groups other terms and cannot classify records`);
      else if (flat.term.deprecated) problems.push(`term "${term}" is deprecated`);
    }
    if (problems.length) throw new RecordError("invalid", "Invalid classifications", problems);
    return out;
  }

  private async reference(
    ctx: TenantContext,
    pack: ConfigPack,
    def: EntityTypeDef,
    input: CreateRecordInput,
    project: EntityRecord | undefined,
    attributes: Record<string, unknown>,
  ): Promise<string> {
    const scheme = pack.namingFor(def.key);
    if (!scheme) {
      const supplied = input.reference?.trim();
      if (!supplied) throw new RecordError("invalid", `Type "${def.key}" has no naming scheme, so a reference must be supplied`);
      return supplied;
    }
    if (scheme.mode !== "generate") {
      if (!input.reference) throw new RecordError("invalid", `Type "${def.key}" uses supplied references (${scheme.mode} mode)`);
      const accepted = scheme.accept(input.reference);
      if (accepted.problems.length) throw new RecordError("invalid", `Reference "${accepted.name}"`, accepted.problems);
      return accepted.name;
    }
    if (input.reference) {
      const accepted = scheme.accept(input.reference);
      if (accepted.problems.length) throw new RecordError("invalid", `Reference "${accepted.name}"`, accepted.problems);
      return accepted.name;
    }
    const context = mergeNaming(
      {
        type: { key: def.key, code: pack.inherited(def.key, "code") ?? "" },
        record: { attributes, name: input.name ?? "" },
        attributes,
        ...(project
          ? { project: { id: project.id, ref: project.reference, code: project.reference, name: project.name, attributes: project.attributes } }
          : {}),
      },
      input.naming,
    );
    const allocator: SequenceAllocator = {
      next: (scope, start) => this.sequences.next(`${ctx.tenantId}|${project?.id ?? "-"}|${scope}`, start),
    };
    try {
      return await scheme.generate(context, allocator);
    } catch (e) {
      if (e instanceof NamingError) throw new RecordError("invalid", `Cannot generate a reference for "${def.key}": ${e.message}`);
      throw e;
    }
  }

  // ---- Update ---------------------------------------------------------------

  /** Patch attributes (null clears a value) and/or rename. Shape is validated; completeness waits for transitions. */
  async update(ctx: TenantContext, id: string, patch: { name?: string; attributes?: Readonly<Record<string, unknown>> }, expectedVersion?: number): Promise<EntityRecord> {
    const current = await this.get(ctx, id);
    if (expectedVersion !== undefined && expectedVersion !== current.version) throw new RecordError("conflict", "Record was changed by someone else");
    const { pack } = await this.typeOf(ctx, current.type);
    const attributes: Record<string, unknown> = { ...current.attributes };
    for (const [k, v] of Object.entries(patch.attributes ?? {})) {
      if (v === null) delete attributes[k];
      else attributes[k] = v;
    }
    await this.checkAttributes(ctx, pack, current.type, attributes);
    const next: EntityRecord = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name.trim() || current.reference } : {}),
      attributes,
      version: current.version + 1,
      updatedAt: iso(this.now()),
      updatedBy: ctx.actorId,
    };
    await this.store.update(ctx, next, current.version);
    await this.event(ctx, id, "updated", { data: { changed: Object.keys(patch.attributes ?? {}) } });
    return next;
  }

  /** Module-owned values. Not validated against attribute definitions. */
  async setFacts(ctx: TenantContext, id: string, facts: Readonly<Record<string, unknown>>): Promise<EntityRecord> {
    const current = await this.get(ctx, id);
    const next: EntityRecord = {
      ...current,
      facts: { ...current.facts, ...facts },
      version: current.version + 1,
      updatedAt: iso(this.now()),
      updatedBy: ctx.actorId,
    };
    await this.store.update(ctx, next, current.version);
    await this.event(ctx, id, "facts", { data: { keys: Object.keys(facts) } });
    return next;
  }

  // ---- Workflow -------------------------------------------------------------

  private async workflowContext(ctx: TenantContext, record: EntityRecord, pack: ConfigPack) {
    const view = await this.view(ctx, record);
    const outgoing = await this.store.edges(ctx, { sourceId: record.id });
    const targets = await this.store.query(ctx, { ids: outgoing.map((e) => e.targetId) });
    const typeOf = new Map(targets.map((t) => [t.id, t.type]));
    return {
      actor: { id: ctx.actorId, roles: ctx.roles ?? [] },
      record: view,
      completeness: pack.completenessChecker(record.type, {
        attributes: record.attributes,
        relationships: outgoing.map((e) => ({ type: e.type, targetType: typeOf.get(e.targetId) ?? "" })),
        record: view,
      }),
    };
  }

  /** Transitions out of the current state and whether each is allowed now, with reasons. */
  async options(ctx: TenantContext, id: string): Promise<TransitionOption[]> {
    const record = await this.get(ctx, id);
    const { pack } = await this.typeOf(ctx, record.type);
    const machine = pack.workflowFor(record.type);
    if (!machine || !record.state) return [];
    return machine.options(record.state, await this.workflowContext(ctx, record, pack));
  }

  /** What the record still needs before it may enter a state. */
  async completeness(ctx: TenantContext, id: string, state: string) {
    const record = await this.get(ctx, id);
    const { pack } = await this.typeOf(ctx, record.type);
    return (await this.workflowContext(ctx, record, pack)).completeness(state);
  }

  async transition(ctx: TenantContext, id: string, transitionKey: string, input: TransitionInput = {}): Promise<EntityRecord> {
    const record = await this.get(ctx, id);
    const { pack } = await this.typeOf(ctx, record.type);
    const machine = pack.workflowFor(record.type);
    if (!machine || !record.state) throw new RecordError("invalid", `Type "${record.type}" has no workflow`);
    const result = machine.apply(record.state, transitionKey, await this.workflowContext(ctx, record, pack), input.comment ? { comment: input.comment } : {});
    if (!result.ok) throw new RecordError("refused", `Cannot ${transitionKey} ${record.reference}`, result.reasons);
    const next: EntityRecord = { ...record, state: result.to, version: record.version + 1, updatedAt: iso(this.now()), updatedBy: ctx.actorId };
    await this.store.update(ctx, next, record.version);
    await this.event(ctx, id, "transitioned", {
      from: result.from,
      to: result.to,
      transition: transitionKey,
      ...(input.comment ? { comment: input.comment } : {}),
    });
    return next;
  }

  // ---- Relationships --------------------------------------------------------

  async link(ctx: TenantContext, type: string, sourceId: string, targetId: string, attributes: Readonly<Record<string, unknown>> = {}): Promise<Edge> {
    if (sourceId === targetId) throw new RecordError("invalid", "A record cannot be related to itself");
    const config = await this.tenantConfig(ctx);
    const rel = config.find("RelationshipType", type);
    if (!rel) throw new RecordError("invalid", `Relationship type "${type}" is not configured`);
    const [source, target] = [await this.get(ctx, sourceId), await this.get(ctx, targetId)];
    if (source.projectId && target.projectId && source.projectId !== target.projectId) {
      throw new RecordError("invalid", "Records in different projects cannot be related");
    }
    if (rel.rules?.length) {
      const { pack: sp } = await this.typeOf(ctx, source.type);
      const { pack: tp } = await this.typeOf(ctx, target.type);
      const sourceLineage = sp.lineage(source.type).map((t) => t.key);
      const targetLineage = tp.lineage(target.type).map((t) => t.key);
      if (!rel.rules.some((r) => sourceLineage.includes(r.source) && targetLineage.includes(r.target))) {
        throw new RecordError("invalid", `"${rel.label}" cannot connect a ${source.type} to a ${target.type}`);
      }
    }
    if (!rel.attributes?.length && Object.keys(attributes).length > 0) {
      throw new RecordError("invalid", `"${rel.label}" carries no attributes`);
    }
    if (rel.attributes?.length) {
      const known = new Set(rel.attributes.map((a) => a.key));
      const unknown = Object.keys(attributes).filter((k) => !known.has(k));
      if (unknown.length) throw new RecordError("invalid", "Unknown relationship attributes", unknown);
    }
    const sameType = await this.store.edges(ctx, { type });
    if (rel.maxTargets === "one" && sameType.some((e) => e.sourceId === sourceId)) {
      throw new RecordError("conflict", `${source.reference} already ${rel.label} another record`);
    }
    if (rel.maxSources === "one" && sameType.some((e) => e.targetId === targetId)) {
      throw new RecordError("conflict", `${target.reference} already ${rel.inverseLabel} another record`);
    }
    if (rel.acyclic) {
      const next = new Map<string, string[]>();
      for (const e of sameType) next.set(e.sourceId, [...(next.get(e.sourceId) ?? []), e.targetId]);
      const seen = new Set<string>();
      const stack = [targetId];
      while (stack.length) {
        const n = stack.pop()!;
        if (n === sourceId) throw new RecordError("invalid", `"${rel.label}" would create a cycle`);
        if (seen.has(n)) continue;
        seen.add(n);
        stack.push(...(next.get(n) ?? []));
      }
    }
    const edge: Edge = {
      id: this.newId(),
      tenantId: ctx.tenantId,
      type,
      sourceId,
      targetId,
      attributes: { ...attributes },
      createdAt: iso(this.now()),
      createdBy: ctx.actorId,
    };
    await this.store.insertEdge(ctx, edge);
    await this.event(ctx, sourceId, "linked", { data: { type, targetId } });
    return edge;
  }

  async unlink(ctx: TenantContext, edgeId: string): Promise<void> {
    const edge = (await this.store.edges(ctx, {})).find((e) => e.id === edgeId);
    if (!edge) throw new RecordError("not_found", `Relationship ${edgeId} not found`);
    await this.store.deleteEdge(ctx, edgeId);
    await this.event(ctx, edge.sourceId, "unlinked", { data: { type: edge.type, targetId: edge.targetId } });
  }

  async related(ctx: TenantContext, id: string, type?: string): Promise<{ outgoing: Edge[]; incoming: Edge[] }> {
    return {
      outgoing: await this.store.edges(ctx, { sourceId: id, ...(type ? { type } : {}) }),
      incoming: await this.store.edges(ctx, { targetId: id, ...(type ? { type } : {}) }),
    };
  }

  // ---- Registers ------------------------------------------------------------

  /** A configured register over a project's records. */
  async register(ctx: TenantContext, projectId: string, registerKey: string): Promise<RegisterView> {
    const config = await this.tenantConfig(ctx);
    const def = config.find("Register", registerKey);
    if (!def) throw new RecordError("invalid", `Register "${registerKey}" is not configured`);
    let types: Set<string> | undefined;
    if (def.entityTypes?.length) {
      types = new Set<string>();
      for (const t of def.entityTypes) for (const d of (await this.typeOf(ctx, t)).pack.descendants(t)) types.add(d);
    }
    const records = await this.store.query(ctx, { projectId, entityClass: def.entityClass });
    const views = await Promise.all(records.map((r) => this.view(ctx, r)));
    return projectRegister(def, views, types ? { entityTypeKeys: types } : {});
  }

  private async event(ctx: TenantContext, recordId: string, kind: HistoryEvent["kind"], extra: Partial<HistoryEvent>): Promise<void> {
    await this.store.appendHistory(ctx, { id: this.newId(), tenantId: ctx.tenantId, recordId, kind, at: iso(this.now()), actor: ctx.actorId, ...extra });
  }
}

/**
 * Fact "open_items" on project records: how many records in the project have
 * a workflow and are not in a complete or cancelled state. Workflow
 * conditions such as "record.open_items equals 0" read it.
 */
export function openItemsFact(options: { classes?: readonly string[] } = {}): FactProvider {
  return async (ctx, record, service) => {
    if (record.entityClass !== "project") return {};
    const children = await service.store.query(ctx, { projectId: record.id });
    let open = 0;
    for (const c of children) {
      if (!c.state || (options.classes && !options.classes.includes(c.entityClass))) continue;
      const { pack } = await service.typeOf(ctx, c.type);
      const category = pack.workflowFor(c.type)?.state(c.state).category;
      if (category !== "complete" && category !== "cancelled") open += 1;
    }
    return { open_items: open };
  };
}
