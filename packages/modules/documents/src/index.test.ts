import { InMemoryFileStore } from "@platform/core";
import { RecordError, testRuntime } from "@platform/records";
import { describe, expect, it } from "vitest";
import { DocumentsModule } from "./index.js";

describe("documents module", () => {
  it("files revisions at the configured location with column metadata and never overwrites", async () => {
    const rt = await testRuntime();
    const c = rt.ctx();
    const files = new InMemoryFileStore();
    const docs = new DocumentsModule(rt.records, files, () => new Date("2026-01-01T00:00:00Z"));
    const project = await rt.records.create(c, { entityClass: "project", type: "fit-out", reference: "EXA" });

    const doc = await docs.create(c, project.id, { type: "paper", attributes: { kind: "drawing", pages: 3 } });
    expect(doc.reference).toBe("EXA-DRA-001");
    expect(doc.facts.location).toBe("papers/issued");
    await expect(docs.create(c, project.id, { type: "paper", attributes: { kind: "note" }, location: "papers/missing" })).rejects.toThrow(/not in the project's document structure/);

    const first = await docs.addRevision(c, doc.id, { fileName: "plan.pdf", content: new TextEncoder().encode("v1"), mediaType: "application/pdf" });
    expect(first.revision).toMatchObject({ revision: "1", fileName: "EXA-DRA-001 rev 1.pdf", sizeBytes: 2, at: "2026-01-01T00:00:00.000Z" });
    const stored = [...files.files.values()][0]!;
    expect(stored.input.location).toBe("papers/issued");
    // Only attributes the library has columns for, plus the revision.
    expect(stored.input.metadata).toEqual({ kind: "drawing", revision: "1" });

    const second = await docs.addRevision(c, doc.id, { revision: "B", fileName: "plan.pdf", content: new TextEncoder().encode("v2") });
    expect(docs.revisions(second.record).map((r) => r.revision)).toEqual(["1", "B"]);
    expect(docs.current(second.record)?.revision).toBe("B");
    expect(second.record.facts.current_revision).toBe("B");
    await expect(docs.addRevision(c, doc.id, { revision: "b", fileName: "x.pdf", content: new Uint8Array(1) })).rejects.toBeInstanceOf(RecordError);
  });
});
