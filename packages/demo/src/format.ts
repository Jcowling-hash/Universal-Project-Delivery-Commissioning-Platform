import type { DemoReport } from "./scenario.js";

const cell = (v: unknown) => (v === undefined || v === null ? "" : String(v).replace(/\|/g, "\\|"));

/** Markdown rendering of a demo report. */
export function formatReport(report: DemoReport): string {
  const out: string[] = ["# Synthetic platform demonstration", ""];
  out.push(`Result: **${report.ok ? "all checks passed" : "some checks failed"}** (${report.checks.filter((c) => c.ok).length}/${report.checks.length}).`, "");
  for (const t of report.tenants) {
    out.push(`## ${t.business} (${t.tenant})`, "", `Pack \`${t.pack}\`. Project **${t.project.reference}** "${t.project.name}", final state \`${t.project.state}\`.`, "");
    out.push(`Workspace: ${t.site.url ?? "not provisioned"} (${t.site.created} created, ${t.site.existing} already present). Libraries: ${t.site.libraries.join(", ")}.`, "");
    out.push(`Records: ${Object.entries(t.records).map(([k, v]) => `${v} ${k}`).join(", ")}.`, "");
    for (const reg of t.registers) {
      out.push(`### Register: ${reg.register}`, "", `| ${reg.columns.map((c) => c.label).join(" | ")} |`, `|${reg.columns.map(() => "---").join("|")}|`);
      for (const row of reg.rows) out.push(`| ${reg.columns.map((c) => cell(row[c.key])).join(" | ")} |`);
      out.push("");
    }
    if (t.refusals.length) {
      out.push("### Actions the platform refused", "");
      for (const x of t.refusals) out.push(`- ${x}`);
      out.push("");
    }
  }
  out.push("## Checks", "", "| Tenant | Check | Result | Detail |", "|---|---|---|---|");
  for (const c of report.checks) out.push(`| ${c.tenant} | ${cell(c.name)} | ${c.ok ? "pass" : "FAIL"} | ${cell(c.detail)} |`);
  return `${out.join("\n")}\n`;
}
