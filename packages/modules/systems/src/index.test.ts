import { RecordError, testRuntime } from "@platform/records";
import { describe, expect, it } from "vitest";
import { SystemsModule } from "./index.js";

describe("systems module", () => {
  it("groups members, nests systems and summarises progress", async () => {
    const rt = await testRuntime();
    const c = rt.ctx();
    const systems = new SystemsModule(rt.records);
    const project = await rt.records.create(c, { entityClass: "project", type: "fit-out", reference: "EXA" });
    const main = await systems.create(c, project.id, { type: "trail", name: "Main trail" });
    const side = await systems.create(c, project.id, { type: "trail", name: "Side trail" });
    const a = await rt.records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id });
    const b = await rt.records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id });

    await systems.addMember(c, main.id, a.id, "part-of");
    await systems.addMember(c, main.id, side.id, "part-of");
    await systems.addMember(c, side.id, b.id, "part-of");
    await expect(systems.addMember(c, a.id, b.id, "part-of")).rejects.toBeInstanceOf(RecordError);
    await expect(systems.addMember(c, side.id, main.id, "part-of")).rejects.toThrow(/cycle/);

    const tree = await systems.tree(c, main.id, "part-of");
    expect(tree.members.map((m) => m.record.reference).sort()).toEqual([a.reference, side.reference].sort());
    expect((await systems.systemsOf(c, b.id, "part-of")).map((s) => s.id)).toEqual([side.id]);

    let summary = await systems.summary(c, main.id, "part-of");
    expect(summary).toMatchObject({ members: 3, byCategory: { not_started: 2, none: 1 }, complete: false });
    await rt.records.transition(c, a.id, "drop", { comment: "Not needed" });
    await rt.records.transition(c, b.id, "drop", { comment: "Not needed" });
    summary = await systems.summary(c, main.id, "part-of");
    expect(summary.complete).toBe(true);
  });
});
