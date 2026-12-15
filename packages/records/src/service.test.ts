import { describe, expect, it } from "vitest";
import { RecordError, testRuntime } from "./index.js";

async function setup() {
  const rt = await testRuntime();
  const ctx = rt.ctx();
  const project = await rt.records.create(ctx, { entityClass: "project", type: "fit-out", reference: "EXA", name: "Example", attributes: { venue: "Hall" } });
  const zone = await rt.records.create(ctx, { entityClass: "location", type: "zone", projectId: project.id });
  return { ...rt, ctx: rt.ctx, c: ctx, project, zone };
}

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RecordError) return e;
    throw e;
  }
  throw new Error("expected a RecordError");
};

describe("RecordService", () => {
  it("creates records with generated references, defaults, classifications and initial state", async () => {
    const { records, c, project, zone } = await setup();
    expect(project.state).toBe("open");
    expect(zone.reference).toBe("EXA-Z01");
    const item = await records.create(c, { entityClass: "asset", type: "display-case", projectId: project.id, attributes: { finish: "oak" } });
    expect(item).toMatchObject({ reference: "EXA-DC-001", state: "planned", classifications: { trade: "joinery" } });
    const second = await records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id });
    expect(second.reference).toBe("EXA-PL-001");
    expect((await records.history(c, item.id)).map((e) => e.kind)).toEqual(["created"]);
  });

  it("rejects wrong classes, abstract types, disallowed children, bad attributes and bad references", async () => {
    const { records, c, project, zone } = await setup();
    expect((await refusal(records.create(c, { entityClass: "system", type: "display-case", projectId: project.id }))).message).toMatch(/belongs to "asset"/);
    expect((await refusal(records.create(c, { entityClass: "asset", type: "exhibit-item", projectId: project.id }))).message).toMatch(/abstract/);
    expect((await refusal(records.create(c, { entityClass: "asset", type: "display-case", projectId: project.id, attributes: { finish: "pine" } }))).code).toBe("invalid");
    const bad = await refusal(records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id, attributes: { zone: project.id } }));
    expect(bad.details.join()).toMatch(/expected location/);
    const ok = await records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id, attributes: { zone: zone.id } });
    expect(ok.attributes.zone).toBe(zone.id);
    expect((await refusal(records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id, classifications: { trade: "making" } }))).details.join()).toMatch(/groups other terms/);
  });

  it("allows partial records but checks completeness, roles, separation of duties and facts on transitions", async () => {
    const { records, c, ctx, project, zone } = await setup();
    const item = await records.create(c, { entityClass: "asset", type: "display-case", projectId: project.id, attributes: { finish: "ash", fixed_by: "actor-a" } });
    const fix = await refusal(records.transition(c, item.id, "fix"));
    expect(fix.details.join()).toMatch(/Fixed on is required; Needs at least 1 "sits in" Zone/);
    await records.update(c, item.id, { attributes: { fixed_on: "2026-01-02" } });
    await records.link(c, "sits-in", item.id, zone.id);
    expect((await records.transition(c, item.id, "fix")).state).toBe("fixed");

    const curator = ctx({ actorId: "actor-b", roles: ["curator"] });
    expect((await refusal(records.transition(ctx({ actorId: "actor-b" }), item.id, "sign-off"))).details.join()).toMatch(/roles: curator/);
    expect((await refusal(records.transition(ctx({ roles: ["curator"] }), item.id, "sign-off"))).details.join()).toMatch(/other than/);
    expect((await refusal(records.transition(curator, item.id, "sign-off"))).details.join()).toMatch(/passing check/);
    expect((await records.options(curator, item.id)).find((o) => o.transition.key === "drop")?.allowed).toBe(true);

    expect((await refusal(records.transition(c, project.id, "finish"))).details).toEqual(["Items still open"]);
    expect((await refusal(records.transition(c, item.id, "drop"))).details.join()).toMatch(/comment/);
    await records.transition(c, item.id, "drop", { comment: "Out of scope" });
    expect((await records.transition(c, project.id, "finish")).state).toBe("done");
    expect((await records.history(c, item.id)).filter((e) => e.kind === "transitioned").map((e) => e.to)).toEqual(["fixed", "dropped"]);
  });

  it("enforces relationship rules, cardinality and acyclicity", async () => {
    const { records, c, project, zone } = await setup();
    const item = await records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id });
    const zone2 = await records.create(c, { entityClass: "location", type: "zone", projectId: project.id });
    await records.link(c, "sits-in", item.id, zone.id);
    expect((await refusal(records.link(c, "sits-in", item.id, zone2.id))).code).toBe("conflict");
    expect((await refusal(records.link(c, "sits-in", zone.id, zone2.id))).message).toMatch(/cannot connect/);
    const t1 = await records.create(c, { entityClass: "system", type: "trail", projectId: project.id });
    const t2 = await records.create(c, { entityClass: "system", type: "trail", projectId: project.id });
    await records.link(c, "part-of", t1.id, t2.id);
    expect((await refusal(records.link(c, "part-of", t2.id, t1.id))).message).toMatch(/cycle/);
    expect((await refusal(records.link(c, "nope", t2.id, t1.id))).message).toMatch(/not configured/);
  });

  it("detects concurrent edits and projects registers", async () => {
    const { records, c, project } = await setup();
    const a = await records.create(c, { entityClass: "asset", type: "display-case", projectId: project.id, attributes: { finish: "oak" } });
    await records.create(c, { entityClass: "asset", type: "plinth", projectId: project.id });
    await records.update(c, a.id, { name: "Front case" }, 1);
    expect((await refusal(records.update(c, a.id, { name: "x" }, 1))).code).toBe("conflict");
    const view = await records.register(c, project.id, "item-register");
    expect(view.rows).toEqual([
      { ref: "EXA-DC-001", state: "planned", finish: "oak" },
      { ref: "EXA-PL-001", state: "planned", finish: undefined },
    ]);
  });

  it("keeps tenants apart", async () => {
    const { records, c, ctx, project } = await setup();
    await expect(records.get(ctx({ tenantId: "other" as never }), project.id)).rejects.toThrow(/not found/);
    expect(await records.list(c, project.id)).toHaveLength(1);
  });
});
