import { testRuntime } from "@platform/records";
import { describe, expect, it } from "vitest";
import { InspectionsModule, inspectionOutcomeFact } from "./index.js";

describe("inspections module", () => {
  it("runs a template against a record, scores responses and feeds the record's workflow", async () => {
    const rt = await testRuntime(undefined, { factProviders: [inspectionOutcomeFact()] });
    const c = rt.ctx();
    const inspections = new InspectionsModule(rt.records);
    const project = await rt.records.create(c, { entityClass: "project", type: "fit-out", reference: "EXA" });
    const zone = await rt.records.create(c, { entityClass: "location", type: "zone", projectId: project.id });
    const item = await rt.records.create(c, {
      entityClass: "asset",
      type: "display-case",
      projectId: project.id,
      attributes: { finish: "oak", fixed_by: "actor-a", fixed_on: "2026-02-01" },
    });
    await rt.records.link(c, "sits-in", item.id, zone.id);
    await rt.records.transition(c, item.id, "fix");

    expect(await inspections.templatesFor(c, item.id)).toEqual(["case-check"]);
    await expect(inspections.start(c, { template: "nope", targetId: item.id })).rejects.toThrow(/not configured/);
    const check = await inspections.start(c, { template: "case-check", targetId: item.id });
    expect(check).toMatchObject({ reference: "EXA-DC-001/C01", state: "draft", facts: { outcome: "incomplete" } });
    await expect(rt.records.transition(c, check.id, "close")).rejects.toThrow(/Answer every item/);
    await expect(inspections.respond(c, check.id, { colour: "red" })).rejects.toThrow(/Unknown inspection items/);

    let scored = await inspections.respond(c, check.id, { level: "pass", gap: 5 });
    expect(scored.facts).toMatchObject({ outcome: "fail", counts: { pass: 1, fail: 1, recorded: 1 } });
    scored = await inspections.respond(c, check.id, { gap: 2 });
    expect(scored.facts.outcome).toBe("pass");

    const curator = rt.ctx({ actorId: "actor-b", roles: ["curator"] });
    await expect(rt.records.transition(curator, item.id, "sign-off")).rejects.toThrow(/passing check/);
    await rt.records.transition(c, check.id, "close");
    await expect(inspections.respond(c, check.id, { gap: 9 })).rejects.toThrow(/can no longer change/);
    expect((await rt.records.transition(curator, item.id, "sign-off")).state).toBe("signed-off");
    expect((await inspections.forTarget(c, item.id)).map((r) => r.id)).toEqual([check.id]);
  });
});
