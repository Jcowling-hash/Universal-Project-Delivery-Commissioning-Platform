import { asId, inMemoryConfig, syntheticContext } from "@platform/core";
import { describe, expect, it } from "vitest";
import { createInspectionsFactory, descriptor } from "./index.js";

describe("inspections module", () => {
  it("creates records against configured types only", async () => {
    const config = inMemoryConfig({ inspections: [{ key: "T1", label: "Synthetic type" }] });
    const factory = createInspectionsFactory(config, () => asId<"record">("r1"));
    const rec = await factory.create(syntheticContext(), {
      projectId: asId<"project">("p1"),
      typeKey: "T1",
      reference: "REF-1",
    });
    expect(rec.module).toBe(descriptor.key);
    await expect(
      factory.create(syntheticContext(), { projectId: asId<"project">("p1"), typeKey: "T2" }),
    ).rejects.toThrow();
  });
});
