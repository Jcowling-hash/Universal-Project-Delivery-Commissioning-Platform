import { describe, expect, it } from "vitest";
import { asId, ModuleRegistry } from "./index.js";

describe("ModuleRegistry", () => {
  it("lists modules sorted by key and rejects duplicates", () => {
    const registry = new ModuleRegistry();
    registry.register({ key: "b", displayName: "B", version: "0.0.0", configSections: [] });
    registry.register({ key: "a", displayName: "A", version: "0.0.0", configSections: [] });
    expect(registry.list().map((m) => m.key)).toEqual(["a", "b"]);
    expect(() =>
      registry.register({ key: "a", displayName: "A", version: "0.0.0", configSections: [] }),
    ).toThrow(/already registered/);
  });
});

describe("asId", () => {
  it("rejects empty ids", () => {
    expect(() => asId<"tenant">(" ")).toThrow();
    expect(asId<"tenant">("t-1")).toBe("t-1");
  });
});
