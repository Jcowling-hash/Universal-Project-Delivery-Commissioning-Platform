# @platform/config-engine

Loads versioned configuration packs, validates them against JSON Schema (2020-12) plus semantic cross-checks, and serves them per tenant at runtime. It implements the `ConfigProvider` port from `@platform/core`.

The engine knows nothing about any business. Everything business-specific lives in packs.

## Pack layout

```
my-pack/
  pack.yaml            # manifest: id, version (semver), name, engine range, documents
  entity-types.yaml    # { kind: EntityType, definitions: [...] }
  naming.yaml          # { kind: NamingScheme, definitions: [...] }
  ...
```

A document holds definitions of one kind. Files can be JSON or YAML and split however the author likes; the checksum covers content, not file layout.

| Kind | Purpose | Schema |
|---|---|---|
| `EntityType` | Configurable record types bound to a module by `entityClass` (project, asset, location, document, inspection, ...). Single inheritance via `parent`, typed `attributes`, naming, workflow, inspections, registers, document structure, phases. | `schemas/entity-type.schema.json` |
| `Taxonomy` | Hierarchical coded classifications (e.g. work areas). | `schemas/taxonomy.schema.json` |
| `NamingScheme` | Naming conventions in the token grammar below. | `schemas/naming-scheme.schema.json` |
| `Workflow` | State machines with role and condition guards. | `schemas/workflow.schema.json` |
| `InspectionTemplate` | Checklists with typed responses and acceptance criteria. | `schemas/inspection-template.schema.json` |
| `Register` | Tabular views: filter, columns, sort, grouping. | `schemas/register.schema.json` |
| `DocumentStructure` | Library/folder/list trees with metadata columns, for site provisioning. | `schemas/document-structure.schema.json` |

Attribute data types and their JSON shapes match the database validator (`text`, `integer`, `decimal`, `boolean`, `date`, `datetime`, `option`, `reference`, `quantity`, `json`; `isMulti` arrays; null, missing and empty list mean "not set"; unknown keys rejected).

## Naming token grammar

```
template := ( literal | token )*          "{{" and "}}" escape braces
token    := "{" path [ ":" width ] ( "|" filter [ "(" args ")" ] )* "}"
```

`{seq}` is a counter allocated per scope (by default every other token's value). Filters: `upper`, `lower`, `trim`, `slug`, `alnum`, `truncate(n)`, `pad(n[,char])`, `default(text)`. Per-token `pattern`s let the engine parse existing names back into their parts.

```yaml
template: "{project.ref}-{area.code}-{type.code}-{seq:4}"   # -> AB-CD001-XYZ-TY-0001
```

## Versioning and tenants

- `id@version` is immutable: re-registering it with different content fails. Bump the version.
- `TenantConfigResolver.bind(scope, { packId: range })` resolves ranges to exact versions at bind time, so a new pack release never changes a tenant silently. A business-level binding overrides the tenant-wide one.
- A scope may use several packs as long as their definition keys don't overlap.
- `TenantContext.configVersions`, when set, selects packs directly.

## Usage

```ts
const registry = new PackRegistry();
await registry.loadDirectory('/path/to/packs');
const resolver = new TenantConfigResolver(registry /*, database-backed BindingStore */);
await resolver.bind({ tenantId }, { 'some.pack': '^1.0.0' });
const provider = new EngineConfigProvider(resolver, { sequences: dbSequenceAllocator });
```

Validate a pack from the command line:

```
pnpm --filter @platform/config-engine build
node packages/config-engine/dist/cli.js validate path/to/pack
```

## Fixtures

`fixtures/packs/demo-orchard` is a synthetic pack for a fictional orchard business. Tests also build a second fictional pack (book restoration) inline to prove two tenants run unrelated configurations. `generic.test.ts` fails if any demo-pack vocabulary appears in engine source or schemas.

## Not yet built

- Database-backed `BindingStore` and `SequenceAllocator` (interfaces are here; the in-memory versions are for tests).
- Installer that writes a validated pack into the `core.*` config tables.
- Data migration when a pack version changes a type incompatibly.
