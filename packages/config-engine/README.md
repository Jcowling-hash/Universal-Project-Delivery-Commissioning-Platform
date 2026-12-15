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
| `DocumentStructure` | Library/folder/list trees with metadata columns, plus optional `site` title/slug templates (engine 1.2), for workspace provisioning by `@platform/provisioning`. | `schemas/document-structure.schema.json` |
| `RelationshipType` | Typed edges: readings both ways, category, cardinality, acyclicity, allowed type pairs, minimum targets for completeness. | `schemas/relationship-type.schema.json` |
| `Role` | Permission bundles and the scopes they may be granted at. | `schemas/role.schema.json` |
| `Rule` | Deterministic calculations and pass/warn/fail-style classifications with guards and project-adjustable parameters. | `schemas/rule.schema.json` |
| `UnitSet` | Units grouped by dimension with linear conversion to a base unit, plus aliases for source text. | `schemas/unit-set.schema.json` |

Attribute data types and their JSON shapes match the database validator (`text`, `integer`, `decimal`, `boolean`, `date`, `datetime`, `option`, `reference`, `quantity`, `json`; `isMulti` arrays; null, missing and empty list mean "not set"; unknown keys rejected).

## Completeness (ADR 0004)

Writes check attribute shape only, so partial records can be saved. What a record must have is checked when it changes state:

* `isRequired: true`: required in every state.
* `requiredWhen: [conditions]`: required while all conditions hold. Conditions read `{ state, attributes, record }`, where `state` is the state being entered.
* Relationship rules with `minTargets` (and optional `requiredWhen`) require outgoing edges.

A workflow transition with a `{ type: complete }` guard is refused while anything is missing:

```ts
const machine = pack.workflowFor('some-type')!;
machine.apply(current, 'submit', {
  actor,
  completeness: pack.completenessChecker('some-type', { attributes, relationships: [{ type: 'located-in', targetType: 'site' }] }),
});
```

`{ type: distinctActor, path: record.attributes.prepared_by }` refuses a transition when the actor is the principal (or one of the principals) at `path`, for separation of duties. Both guards fail closed when the context lacks what they need.

## Type metadata, groups and units

* `aliases` on entity types and taxonomy terms let imports map source vocabulary: `pack.resolveEntityType(class, text)`, `pack.resolveTerm(taxonomy, text)`.
* `properties` holds scalar type-level metadata for modules and rules.
* `attributeGroups` (inherited, ordered) and attribute `group`/`order` lay out forms and documents.
* Quantity attributes can name a `dimension` and `canonicalUnit`. Without explicit `units` they accept every unit of the dimension. `pack.units.convert(value, from, to)` converts.
* Taxonomy terms with `selectable: false` group other terms and cannot classify records.

## Rules

A `Rule` either computes a value (`expression`) or classifies (`bands`, first match wins, else `otherwise`). It declares typed `inputs` (optional ones may be blank), `parameters` with an override policy (`none`, `any`, `decrease`, `increase`) so a project can tighten a limit but not loosen it, named intermediate values (`let`), and `guards` that end evaluation with an outcome before the body runs (for example when a value is blank or zero).

```yaml
- key: flow-check
  label: Flow check
  inputs:
    - { key: target, label: Target, type: number, required: false }
    - { key: measured, label: Measured, type: number, required: false }
  parameters:
    - { key: warn_limit, label: Warning limit, value: 5, override: decrease }
  guards:
    - { when: "not isSet(target) or not isSet(measured) or target == 0", outcome: not_measured }
  let:
    - { key: deviation, expression: "(measured - target) / target * 100" }
  bands:
    - { when: "abs(deviation) <= warn_limit", outcome: pass }
  otherwise: fail
```

`pack.rules.evaluate(key, inputs, { parameters })` never throws for bad data. It returns `status` (`ok`, `guarded`, `invalid`, `error`), the value or outcome, messages, and the inputs, parameters and intermediate values it used, so a result can be stored with its evidence.

Expression language: numbers, strings, `true`, `false`, `null`; `+ - * / % ^`; `== != < <= > >=`; `and or not`; functions `abs min max sqrt pow round floor ceil pi if isSet coalesce` and `call("rule-key", args...)` to use another rule (positional inputs; a guarded result comes back as null). Arithmetic on blanks, division by zero and non-finite results are errors. Expressions are parsed and evaluated by the engine only, with no access to the host language. Pack validation checks syntax, names, functions, call targets and arity, call cycles and declared outcomes.

## Naming token grammar

```
template := ( literal | token )*          "{{" and "}}" escape braces
token    := "{" path [ ":" width ] ( "|" filter [ "(" args ")" ] )* "}"
```

A scheme's `mode` is `generate` (default, the platform renders names), `validate` (names are supplied and must match) or `preserve` (names are issued by someone else and kept exactly as given, apart from surrounding whitespace). `scheme.accept(text)` checks a supplied name and parses it when it matches. `uniqueWithin` lists the context paths that scope uniqueness.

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
