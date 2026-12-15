import type { DocumentStructureDef } from "@platform/config-engine";
import { asId, syntheticContext } from "@platform/core";
import { describe, expect, it } from "vitest";
import {
  blueprintFromDocumentStructure,
  buildPlan,
  columnFromAttribute,
  executePlan,
  InMemoryProvisioningStore,
  ProvisioningService,
  toSafeName,
  toSlug,
  type WorkspacePort,
} from "./index.js";

const structure: DocumentStructureDef = {
  key: "workspace",
  label: "Workspace",
  site: { title: "{project.code} {project.name}", slug: "{project.code}-{project.name}" },
  nodes: [
    {
      key: "lib-a",
      label: "{project.code} Library A",
      type: "library",
      metadata: [
        { key: "status", label: "Status", dataType: "option", optionSet: [{ value: "open", label: "Open" }, { value: "old", label: "Old", deprecated: true }] },
      ],
      children: [
        {
          key: "inbox",
          label: "Inbox",
          type: "folder",
          metadata: [{ key: "received_on", label: "Received", dataType: "date" }],
          children: [{ key: "late", label: "Late: {project.code}", type: "folder" }],
        },
        { key: "archive", label: "Archive", type: "folder" },
      ],
    },
    { key: "items", label: "Items", type: "list", metadata: [{ key: "ref", label: "Reference", dataType: "text", isRequired: true }] },
  ],
};
const context = { project: { code: "P100", name: "Demo Project" } };

describe("blueprintFromDocumentStructure", () => {
  it("maps containers, folders and metadata columns", () => {
    const bp = blueprintFromDocumentStructure(structure);
    expect(bp.template).toBe("collaboration");
    expect(bp.containers.map((c) => [c.key, c.kind])).toEqual([
      ["lib-a", "library"],
      ["items", "list"],
    ]);
    // Folder metadata lands on the library.
    expect(bp.containers[0]!.columns.map((c) => c.name)).toEqual(["status", "received_on"]);
    expect(bp.containers[0]!.columns[0]!.choices).toEqual(["open"]);
  });

  it("maps every attribute data type to a column kind", () => {
    const kind = (dataType: Parameters<typeof columnFromAttribute>[0]["dataType"], isMulti = false) =>
      columnFromAttribute({ key: "k-1", label: "K", dataType, isMulti }).kind;
    expect(["text", "integer", "decimal", "quantity", "boolean", "date", "datetime", "option", "reference", "json"].map((t) => kind(t as never))).toEqual([
      "text", "number", "number", "number", "boolean", "dateTime", "dateTime", "choice", "text", "note",
    ]);
    expect(kind("option", true)).toBe("note");
    expect(columnFromAttribute({ key: "k-1", label: "K", dataType: "text" }).name).toBe("k_1");
  });
});

describe("buildPlan", () => {
  it("renders templates, records locations and orders steps", () => {
    const plan = buildPlan(blueprintFromDocumentStructure(structure), context);
    expect(plan.slug).toBe("p100-demo-project");
    expect(plan.steps[0]).toEqual({ kind: "ensureSite", title: "P100 Demo Project", slug: "p100-demo-project", template: "collaboration" });
    expect(plan.steps.map((s) => s.kind)).toEqual([
      "ensureSite",
      "ensureContainer",
      "ensureColumn",
      "ensureColumn",
      "ensureFolder",
      "ensureFolder",
      "ensureFolder",
      "ensureContainer",
      "ensureColumn",
    ]);
    expect(plan.locations["lib-a/inbox/late"]).toEqual({ container: "lib-a", containerName: "P100 Library A", folderPath: "Inbox/Late- P100" });
    expect(plan.locations.items).toEqual({ container: "items", containerName: "Items", folderPath: "" });
  });

  it("fails on missing template values and colliding names", () => {
    expect(() => buildPlan(blueprintFromDocumentStructure(structure), { project: { code: "P1" } })).toThrow(/project\.name/);
    const dup: DocumentStructureDef = { ...structure, nodes: [{ key: "a", label: "Same", type: "library" }, { key: "b", label: "same", type: "list" }] };
    expect(() => buildPlan(blueprintFromDocumentStructure(dup), context)).toThrow(/same name/);
  });

  it("makes names and slugs safe", () => {
    expect(toSlug("Café  Ünit_7!")).toBe("cafe-unit-7");
    expect(toSafeName(' a:b*c? . ')).toBe("a-b-c-");
    expect(() => toSafeName("...")).toThrow();
  });
});

describe("executePlan and ProvisioningService", () => {
  it("stops at the first failure, skips the rest and records what happened", async () => {
    let calls = 0;
    const port: WorkspacePort = {
      provider: "test",
      apply: async (_ctx, _slug, step) => {
        calls++;
        if (step.kind === "ensureFolder") throw new Error("boom");
        return { outcome: "created", externalId: `id-${calls}`, details: step.kind === "ensureContainer" ? { driveId: `d-${calls}` } : {} };
      },
    };
    const plan = buildPlan(blueprintFromDocumentStructure(structure), context);
    const results = await executePlan(syntheticContext(), plan, port);
    expect(results.find((r) => r.outcome === "failed")).toMatchObject({ error: "boom" });
    expect(results.filter((r) => r.outcome === "skipped")).toHaveLength(4);

    const store = new InMemoryProvisioningStore();
    const service = new ProvisioningService(port, store);
    const report = await service.provision(syntheticContext(), { projectId: asId("p1"), blueprint: blueprintFromDocumentStructure(structure), context });
    expect(report.ok).toBe(false);
    const resources = await store.list(syntheticContext(), asId("p1"));
    expect(resources.map((r) => [r.kind, r.status])).toEqual([
      ["site", "ready"],
      ["library", "ready"],
      ["folder", "failed"],
    ]);
    expect(await service.locate(syntheticContext(), asId("p1"), "lib-a")).toMatchObject({ folderPath: "", details: { driveId: expect.any(String) } });
    expect(await service.locate(syntheticContext(), asId("p1"), "lib-a/inbox")).toBeUndefined();
  });
});
