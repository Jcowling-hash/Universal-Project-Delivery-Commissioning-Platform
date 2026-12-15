import { EngineConfigProvider, PackRegistry, TenantConfigResolver, type RawPack } from "@platform/config-engine";
import { asId, type TenantContext } from "@platform/core";
import { openItemsFact, RecordService, type FactProvider } from "./service.js";
import { InMemoryRecordStore } from "./store.js";

/**
 * A small synthetic pack for module tests: a fictional exhibition fit-out.
 * Neutral on purpose; real business packs live outside this repository.
 */
export function exhibitionPack(version = "1.0.0"): RawPack {
  const docs: Record<string, unknown> = {
    "types.json": {
      kind: "EntityType",
      definitions: [
        {
          key: "fit-out",
          label: "Fit-out",
          entityClass: "project",
          code: "FO",
          workflow: "project-flow",
          documentStructure: "fit-out-docs",
          allowedChildren: ["zone", "exhibit-item", "trail", "check", "paper"],
          attributes: [{ key: "venue", label: "Venue", dataType: "text", isRequired: true }],
        },
        { key: "zone", label: "Zone", entityClass: "location", code: "ZN", naming: "zone-ref" },
        {
          key: "exhibit-item",
          label: "Exhibit item",
          entityClass: "asset",
          abstract: true,
          naming: "item-ref",
          workflow: "item-flow",
          attributes: [
            { key: "zone", label: "Zone", dataType: "reference", referenceTo: "location" },
            { key: "fixed_on", label: "Fixed on", dataType: "date", requiredWhen: [{ path: "state", op: "in", value: ["fixed", "signed-off"] }] },
            { key: "fixed_by", label: "Fixed by", dataType: "text" },
          ],
        },
        {
          key: "display-case",
          label: "Display case",
          entityClass: "asset",
          parent: "exhibit-item",
          code: "DC",
          aliases: ["Case", "Vitrine"],
          classifications: { trade: "joinery" },
          inspections: ["case-check"],
          attributes: [
            { key: "width", label: "Width", dataType: "quantity", units: ["mm"], validation: { min: 1 } },
            { key: "finish", label: "Finish", dataType: "option", isRequired: true, optionSet: [{ value: "oak", label: "Oak" }, { value: "ash", label: "Ash" }] },
          ],
        },
        { key: "plinth", label: "Plinth", entityClass: "asset", parent: "exhibit-item", code: "PL", classifications: { trade: "joinery" } },
        { key: "trail", label: "Visitor trail", entityClass: "system", code: "TR", naming: "trail-ref" },
        {
          key: "check",
          label: "Check",
          entityClass: "inspection",
          code: "CHK",
          naming: "check-ref",
          workflow: "check-flow",
          attributes: [
            { key: "template", label: "Template", dataType: "text", isRequired: true },
            { key: "target", label: "Target", dataType: "reference", referenceTo: "asset", isRequired: true },
          ],
        },
        {
          key: "paper",
          label: "Paper",
          entityClass: "document",
          code: "DOC",
          naming: "paper-ref",
          properties: { "document-location": "papers/issued" },
          attributes: [
            { key: "kind", label: "Kind", dataType: "option", isRequired: true, optionSet: [{ value: "drawing", label: "Drawing" }, { value: "note", label: "Note" }] },
            { key: "pages", label: "Pages", dataType: "integer" },
          ],
        },
      ],
    },
    "taxonomies.json": {
      kind: "Taxonomy",
      definitions: [
        {
          key: "trade",
          label: "Trade",
          terms: [
            { key: "making", label: "Making", selectable: false, children: [{ key: "joinery", label: "Joinery", code: "JNR" }, { key: "paint", label: "Paint", code: "PNT" }] },
          ],
        },
      ],
    },
    "naming.json": {
      kind: "NamingScheme",
      definitions: [
        { key: "zone-ref", label: "Zone", template: "{project.ref}-Z{seq:2}" },
        { key: "item-ref", label: "Item", template: "{project.ref}-{type.code}-{seq:3}" },
        { key: "trail-ref", label: "Trail", template: "{project.ref}-T{seq:2}" },
        { key: "check-ref", label: "Check", template: "{target.ref}/C{seq:2}" },
        { key: "paper-ref", label: "Paper", template: "{project.ref}-{attributes.kind|upper|truncate(3)}-{seq:3}" },
      ],
    },
    "workflows.json": {
      kind: "Workflow",
      definitions: [
        {
          key: "project-flow",
          label: "Project",
          initialState: "open",
          states: [
            { key: "open", label: "Open", category: "in_progress" },
            { key: "done", label: "Done", category: "complete", terminal: true },
          ],
          transitions: [
            { key: "finish", label: "Finish", from: ["open"], to: "done", guards: [{ type: "condition", condition: { path: "record.open_items", op: "equals", value: 0 }, message: "Items still open" }] },
          ],
        },
        {
          key: "item-flow",
          label: "Item",
          initialState: "planned",
          states: [
            { key: "planned", label: "Planned", category: "not_started" },
            { key: "fixed", label: "Fixed", category: "in_progress" },
            { key: "signed-off", label: "Signed off", category: "complete", terminal: true },
            { key: "dropped", label: "Dropped", category: "cancelled", terminal: true },
          ],
          transitions: [
            { key: "fix", label: "Fix", from: ["planned"], to: "fixed", guards: [{ type: "complete" }] },
            {
              key: "sign-off",
              label: "Sign off",
              from: ["fixed"],
              to: "signed-off",
              guards: [
                { type: "role", anyOf: ["curator"] },
                { type: "distinctActor", path: "record.attributes.fixed_by" },
                { type: "condition", condition: { path: "record.inspection_outcome", op: "equals", value: "pass" }, message: "Needs a passing check" },
                { type: "complete" },
              ],
            },
            { key: "drop", label: "Drop", from: "*", to: "dropped", requiresComment: true },
          ],
        },
        {
          key: "check-flow",
          label: "Check",
          initialState: "draft",
          states: [
            { key: "draft", label: "Draft", category: "in_progress" },
            { key: "closed", label: "Closed", category: "complete", terminal: true },
          ],
          transitions: [
            { key: "close", label: "Close", from: ["draft"], to: "closed", guards: [{ type: "condition", condition: { path: "record.outcome", op: "in", value: ["pass", "fail"] }, message: "Answer every item" }] },
          ],
        },
      ],
    },
    "inspections.json": {
      kind: "InspectionTemplate",
      definitions: [
        {
          key: "case-check",
          label: "Case check",
          sections: [
            {
              key: "main",
              label: "Main",
              items: [
                { key: "level", prompt: "Case is level", response: { type: "pass_fail" } },
                { key: "gap", prompt: "Door gap", response: { type: "number", unit: "mm", min: 1, max: 3 } },
                { key: "note", prompt: "Note", required: false, response: { type: "text" } },
              ],
            },
          ],
        },
      ],
    },
    "relationships.json": {
      kind: "RelationshipType",
      definitions: [
        {
          key: "sits-in",
          label: "sits in",
          inverseLabel: "holds",
          maxTargets: "one",
          rules: [{ source: "exhibit-item", target: "zone", minTargets: 1, requiredWhen: [{ path: "state", op: "in", value: ["fixed", "signed-off"] }] }],
        },
        { key: "part-of", label: "is part of", inverseLabel: "includes", acyclic: true, rules: [{ source: "exhibit-item", target: "trail" }, { source: "trail", target: "trail" }] },
      ],
    },
    "registers.json": {
      kind: "Register",
      definitions: [
        {
          key: "item-register",
          label: "Items",
          entityClass: "asset",
          entityTypes: ["exhibit-item"],
          columns: [
            { key: "ref", label: "Ref", source: "reference" },
            { key: "state", label: "State", source: "state" },
            { key: "finish", label: "Finish", source: "attributes.finish" },
          ],
          sort: [{ column: "ref" }],
        },
      ],
    },
    "documents.json": {
      kind: "DocumentStructure",
      definitions: [
        {
          key: "fit-out-docs",
          label: "Fit-out documents",
          site: { title: "{project.ref} {project.name}", slug: "{project.ref}" },
          nodes: [
            {
              key: "papers",
              label: "Papers",
              type: "library",
              metadata: [
                { key: "kind", label: "Kind", dataType: "option", optionSet: [{ value: "drawing", label: "Drawing" }, { value: "note", label: "Note" }] },
                { key: "revision", label: "Revision", dataType: "text" },
              ],
              children: [{ key: "issued", label: "Issued", type: "folder" }],
            },
          ],
        },
      ],
    },
  };
  return {
    manifest: { id: "test.exhibition", version, name: "Exhibition fit-out (synthetic test pack)", engine: ">=1.2.0 <2.0.0", documents: Object.keys(docs) },
    documents: docs,
  };
}

export interface TestRuntime {
  readonly registry: PackRegistry;
  readonly config: EngineConfigProvider;
  readonly store: InMemoryRecordStore;
  readonly records: RecordService;
  /** Context for the bound tenant; override actor or roles per call. */
  ctx(overrides?: Partial<TenantContext>): TenantContext;
}

/** A RecordService bound to one or more raw packs for a synthetic tenant. */
export async function testRuntime(packs: readonly RawPack[] = [exhibitionPack()], options: { tenantId?: string; factProviders?: FactProvider[] } = {}): Promise<TestRuntime> {
  const registry = new PackRegistry();
  const selection: Record<string, string> = {};
  for (const raw of packs) {
    const pack = registry.registerRaw(raw);
    selection[pack.id] = pack.version;
  }
  const resolver = new TenantConfigResolver(registry);
  const tenantId = options.tenantId ?? "tenant-test";
  await resolver.bind({ tenantId }, selection);
  const config = new EngineConfigProvider(resolver);
  const store = new InMemoryRecordStore();
  const records = new RecordService(config, store, { factProviders: [openItemsFact(), ...(options.factProviders ?? [])] });
  return {
    registry,
    config,
    store,
    records,
    ctx: (overrides = {}) => ({
      tenantId: asId<"tenant">(tenantId),
      organisationId: asId<"organisation">("org-test"),
      actorId: "actor-a",
      configVersions: {},
      ...overrides,
    }),
  };
}
