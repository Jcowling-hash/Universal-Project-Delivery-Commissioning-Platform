import { describe, expect, it } from "vitest";
import { formatReport, runDemo } from "./index.js";

describe("synthetic demonstration", () => {
  it("runs two unrelated businesses end to end on one platform", async () => {
    const report = await runDemo();
    const failed = report.checks.filter((c) => !c.ok);
    expect(failed).toEqual([]);
    expect(report.tenants.map((t) => t.project.state)).toEqual(["live", "handed-over"]);
    const [bikes, orchard] = report.tenants;
    expect(bikes!.records).toMatchObject({ location: 2, asset: 3, system: 1, inspection: 3, document: 2 });
    expect(orchard!.records).toMatchObject({ location: 1, asset: 3, inspection: 2, document: 1 });
    const stations = bikes!.registers.find((r) => r.register === "station-register")!;
    expect(stations.rows.map((r) => [r.tag, r.state, r.check])).toEqual([
      ["HB-NR001-DS-0001", "accepted", "pass"],
      ["HB-NR001-DS-0002", "accepted", "pass"],
      ["HB-NR001-PK-0001", "cancelled", "none"],
    ]);
    expect(formatReport(report)).toContain("all checks passed");
  });
});
