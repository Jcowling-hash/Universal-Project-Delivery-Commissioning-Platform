# ADR 0006: One record runtime under the functional modules

Status: Proposed (2026-12-15)

## Context

Assets, systems, documents and inspections differ in behaviour but share most mechanics: configured types with inherited attributes, generated or supplied references, workflow with completeness and role guards, typed relationships, registers and history. The skeleton gave each module a `RecordFactory` and nothing else.

## Decision

1. `@platform/records` holds the shared runtime. `RecordService` reads the tenant's configuration on every call (through `EngineConfigProvider`) and persists through the `RecordStore` port, which mirrors `core.entity`, `core.relationship` and `core.workflow_event`.
2. Writes validate shape only (ADR 0004). Reference attributes must point at an existing record of the declared class or type. Completeness, roles, separation of duties and conditions are checked by the workflow on transitions.
3. Modules own behaviour, not storage:
   * **assets**: create, relate, type resolution by key/label/code/alias, row import with per-row errors and dry runs.
   * **systems**: membership through a configured relationship (member to system), nesting, trees, progress by workflow state category.
   * **documents**: document records in the database; files in the `FileStore` at the node path named by the type property `document-location` (or given per document). Revisions get distinct file names and are never overwritten; library columns receive only the attributes the container declares, plus `revision`.
   * **inspections**: start a configured template against a record (restricted to the type's `inspections` list when present), record responses, score with the engine, and keep responses and outcome as facts.
4. **Facts** are module-owned values on a record (an inspection outcome, a revision list). **Fact providers** compute derived values at transition and register time: `openItemsFact` (`open_items` on projects) and `inspectionOutcomeFact` (`inspection_outcome` on inspected records). Workflow conditions read them as `record.<key>`, so packs can gate transitions on them without code.
5. Modules never import each other. They meet through records, relationships and facts.

## Consequences

* A new business needs a pack, not code. A new kind of module needs only its behaviour; storage, naming and workflow come from the runtime.
* `InMemoryRecordStore` serves tests and the demo. A PostgreSQL `RecordStore` needs the pack installer first (config rows must exist for the foreign keys). Two mismatches to settle there: pack keys allow hyphens but `core.config_key` does not, and pack `referenceTo` names a class while `attribute_definition.reference_entity_type_id` names a type.
* Fact providers run per record, which is fine in memory; the database store should compute them in queries.
