import { testRuntime } from "@platform/records";
import { describe, expect, it } from "vitest";
import { AssetsModule, descriptor } from "./index.js";

describe("assets module", () => {
  it("creates, resolves types by alias and imports rows independently", async () => {
    const rt = await testRuntime();
    const c = rt.ctx();
    const assets = new AssetsModule(rt.records);
    expect(descriptor.key).toBe("assets");
    const project = await rt.records.create(c, { entityClass: "project", type: "fit-out", reference: "EXA" });
    await rt.records.create(c, { entityClass: "location", type: "zone", projectId: project.id });

    expect(await assets.resolveType(c, "vitrine")).toBe("display-case");
    expect(await assets.resolveType(c, "Exhibit item")).toBeUndefined(); // abstract

    const results = await assets.import(c, project.id, [
      { type: "Case", attributes: { finish: "oak" }, relate: [{ relationship: "sits-in", entityClass: "location", reference: "EXA-Z01" }] },
      { type: "Plinth" },
      { type: "Unknown thing" },
      { type: "Case", attributes: { finish: "pine" } },
      { type: "Plinth", relate: [{ relationship: "sits-in", entityClass: "location", reference: "EXA-Z99" }] },
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false, false]);
    expect(results[2]!.errors).toEqual(['Unknown asset type "Unknown thing"']);
    expect(results[4]!.errors).toEqual(['No location with reference "EXA-Z99"']);
    const created = await assets.list(c, project.id);
    expect(created.map((r) => r.reference).sort()).toEqual(["EXA-DC-001", "EXA-PL-001"]);
    expect((await rt.records.related(c, results[0]!.record!.id, "sits-in")).outgoing).toHaveLength(1);

    const dry = await assets.import(c, project.id, [{ type: "Plinth" }], { dryRun: true });
    expect(dry).toEqual([{ row: 1, ok: true, errors: [] }]);
    expect(await assets.list(c, project.id)).toHaveLength(2);
  });
});
