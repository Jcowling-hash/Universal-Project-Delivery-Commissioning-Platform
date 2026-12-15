import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPackFromDirectory } from "@platform/config-engine";
import { describe, expect, it } from "vitest";
import { PACK_DIRS } from "./runtime.js";

/**
 * Guard: the runtime (core, records, provisioning, modules, API) must know
 * nothing about the demo businesses. Every type key, type label and taxonomy
 * label in both demo packs is searched for in the runtime source.
 */
const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));
const RUNTIME_SRC = ["core/src", "records/src", "provisioning/src", "modules/assets/src", "modules/systems/src", "modules/documents/src", "modules/inspections/src", "../apps/api/src"].map((p) => join(PACKAGES, p));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return name.endsWith(".test.ts") || name === "testing.ts" ? [] : [full];
  });
}

describe("runtime stays domain-neutral", () => {
  it("contains no demo pack vocabulary", async () => {
    const vocabulary = new Set<string>(["harbourline", "fernhollow"]);
    for (const dir of Object.values(PACK_DIRS)) {
      const pack = (await loadPackFromDirectory(dir)).pack!;
      for (const t of pack.list("EntityType")) [t.key, t.label].forEach((w) => vocabulary.add(w.toLowerCase()));
      for (const t of pack.list("Taxonomy")) for (const term of pack.terms(t.key).values()) vocabulary.add(term.term.label.toLowerCase());
    }
    const corpus = RUNTIME_SRC.flatMap(files).map((f) => readFileSync(f, "utf8").toLowerCase()).join("\n");
    const leaks = [...vocabulary].filter((w) => w.length > 4 && corpus.includes(w));
    expect(leaks).toEqual([]);
  });
});
