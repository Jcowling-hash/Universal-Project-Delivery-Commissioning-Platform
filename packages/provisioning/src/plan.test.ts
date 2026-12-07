import { syntheticContext } from "@platform/core";
import { describe, expect, it } from "vitest";
import { buildPlan, executePlan, type WorkspaceBlueprint, type WorkspacePort } from "./index.js";

const blueprint: WorkspaceBlueprint = {
  key: "demo",
  titleTemplate: "{code} {name}",
  slugTemplate: "{code}-{name}",
  libraries: [
    {
      name: "Library A",
      folders: ["{code}/Inbox", "{code}/Archive", "{code}/Inbox"],
      columns: [{ name: "Status", kind: "choice", choices: ["Open", "Closed"] }],
    },
  ],
  lists: [{ name: "Register", columns: [{ name: "Reference", kind: "text", required: true }] }],
};

describe("buildPlan", () => {
  it("renders templates, dedupes folders and orders steps", () => {
    const plan = buildPlan(blueprint, { code: "P100", name: "Demo Project" });
    expect(plan.steps[0]).toEqual({ kind: "ensureSite", title: "P100 Demo Project", slug: "p100-demo-project" });
    expect(plan.steps.map((s) => s.kind)).toEqual([
      "ensureSite",
      "ensureLibrary",
      "ensureColumn",
      "ensureFolder",
      "ensureFolder",
      "ensureList",
      "ensureColumn",
    ]);
  });

  it("fails on missing template values", () => {
    expect(() => buildPlan(blueprint, { code: "P100" })).toThrow(/name/);
  });
});

describe("executePlan", () => {
  it("stops at the first failure", async () => {
    const plan = buildPlan(blueprint, { code: "P1", name: "X" });
    let calls = 0;
    const port: WorkspacePort = {
      apply: async (_ctx, _slug, step) => {
        calls++;
        if (step.kind === "ensureColumn") throw new Error("boom");
        return "created";
      },
    };
    const results = await executePlan(syntheticContext(), plan, port);
    expect(results.at(-1)).toMatchObject({ outcome: "failed", error: "boom" });
    expect(calls).toBe(3);
  });
});
