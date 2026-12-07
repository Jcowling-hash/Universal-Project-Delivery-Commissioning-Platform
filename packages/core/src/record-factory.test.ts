import { describe, expect, it } from "vitest";
import { asId, inMemoryConfig, RecordFactory, syntheticContext } from "./index.js";

const config = inMemoryConfig(
  { widgets: [{ key: "W1", label: "Widget type one", namingRule: "widget" }, { key: "W2", label: "Free text" }] },
  { widget: "{area}-{type}-{seq}" },
);
let n = 0;
const factory = new RecordFactory("widgets", config, () => asId<"record">(`r${++n}`));
const ctx = syntheticContext();
const projectId = asId<"project">("p1");

describe("RecordFactory", () => {
  it("builds the reference from the configured naming rule", async () => {
    const rec = await factory.create(ctx, {
      projectId,
      typeKey: "W1",
      namingValues: { area: "A", type: "W1", seq: "001" },
    });
    expect(rec).toMatchObject({ module: "widgets", reference: "A-W1-001", tenantId: "tenant-demo" });
  });

  it("rejects unconfigured types", async () => {
    await expect(factory.create(ctx, { projectId, typeKey: "nope" })).rejects.toThrow(/not configured/);
  });

  it("requires a reference when the type has no naming rule", async () => {
    await expect(factory.create(ctx, { projectId, typeKey: "W2" })).rejects.toThrow(/reference must be supplied/);
    const rec = await factory.create(ctx, { projectId, typeKey: "W2", reference: "X" });
    expect(rec.reference).toBe("X");
  });
});
