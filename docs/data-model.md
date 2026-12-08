# Universal data model

Status: proposed. Package: `@platform/db` (`packages/db`). Target: PostgreSQL 16.

The core schema knows about tenants, businesses, projects, typed records, edges between records, and the configuration that gives those records meaning. It knows nothing about any industry. Every business-specific concept (what a project type is, which record types exist, which attributes they carry, how they are named, which states they move through, how they are classified) is a configuration row, installed per tenant.

## Hierarchy

```
tenant                      isolation boundary (RLS on tenant_id)
 ├─ directory_link          external identity/collaboration directory, tenant-wide or for one business
 ├─ principal               a user inside the tenant
 ├─ business                operating unit; configuration can be tenant-wide or per business
 │   └─ project             typed by an entity_type of class "project"
 │       ├─ project_config_pin  configuration package versions the project was created with
 │       └─ entity          typed record: asset, system, location, document, inspection, record
 │           ├─ relationship        typed directed edge to another entity
 │           ├─ entity_classification  term from a taxonomy
 │           ├─ entity_file         file revisions in external storage
 │           └─ workflow_event      state history
 └─ configuration (below)
```

ADR 0001 calls the business level "organisation"; the schema uses `business`. ADR 0001's `PlatformRecord` and `RecordLink` are `entity` and `relationship` here.

An entity with `project_id = NULL` is a business-level record (for example a reusable library item).

## Configuration

| Table | Purpose |
|---|---|
| `config_package` | Provenance: which package (key + semver + checksum) installed a row. |
| `entity_class` | Global, platform-owned list of modules a type binds to: `project`, `asset`, `system`, `location`, `document`, `inspection`, `record`. These are software behaviours, not business categories. |
| `entity_type` | A configurable record type. Single inheritance through `parent_type_id` (same class, no cycles). Optional workflow and naming scheme. `is_abstract` types cannot be instantiated. `aliases` (source vocabulary), `properties` (scalar type metadata) and `attribute_groups` come from the type's configuration. |
| `attribute_definition` | Typed attribute on a type. Inherited by subtypes; a subtype can redefine a key (nearest wins). `group_label`/`ordinal` place it in a group; `dimension`/`canonical_unit` tie quantities to a unit set; `required_when` makes it conditionally required for completeness. |
| `option_set`, `option_item` | Enumerations for `option` attributes. |
| `taxonomy`, `taxonomy_term` | Hierarchical classifications (disciplines, categories, zones). Can be limited to some entity classes and to one term per entity. Terms carry `aliases` for source vocabulary; terms with `is_selectable = false` group others and cannot classify records. |
| `relationship_type`, `relationship_rule` | Edge types with forward/inverse names, cardinality (`max_targets`, `max_sources`), and optional acyclicity. Rules restrict which type pairs an edge may connect; a rule on a parent type covers its subtypes; no rules means any pair. `category` groups types; `min_targets` and `required_when` on a rule feed completeness checks. |
| `workflow_definition`, `workflow_state`, `workflow_transition` | State machines. One initial state per workflow; new records start there. |
| `naming_scheme`, `naming_counter` | Identifier patterns and atomic counters (`core.next_sequence_value`). The pattern syntax belongs to the naming engine. `mode` is `generate`, `validate` or `preserve` (externally issued identifiers kept exactly); `unique_within` scopes uniqueness. |
| `role` | Permission bundles. Granted through `membership` at tenant, business or project scope. |
| `template` | Versioned content owned by engines (project structures, registers, reports, site layouts). The core stores it and does not interpret it. |

Every configuration row has `tenant_id` (never NULL), `business_id` (NULL = tenant-wide), `config_package_id` (NULL = authored in-app) and a stable `key`, unique per (tenant, business). When the same key exists at both levels, the application resolves the business row first.

Platform defaults are not shared rows. They ship as configuration packages and are installed into each tenant. This keeps RLS to one rule and stops one tenant's edits leaking to another.

## Typed attributes

Projects and entities store attributes in a `jsonb` object. A trigger validates the whole object against the type's effective attribute definitions on insert and whenever attributes or type change.

| `data_type` | JSON shape | Rules (`validation`) |
|---|---|---|
| `text` | string | `min_length`, `max_length`, `pattern` |
| `integer` | whole number | `min`, `max` |
| `decimal` | number | `min`, `max` |
| `boolean` | true / false | |
| `date` | `"YYYY-MM-DD"` | |
| `datetime` | ISO 8601 string with time and offset (`Z` or `±hh:mm`) | |
| `option` | string, an active `option_item.value` of the set | |
| `reference` | uuid string of a visible entity of the referenced type or a subtype | |
| `quantity` | `{"value": number, "unit": "text"}` (unit optional) | `min`, `max` on value; `units` (allowed unit list) |
| `json` | anything | |

`is_multi` attributes are JSON arrays; each element is validated. `null`, a missing key, and an empty list all count as not set. Unknown keys are rejected.

Writes validate shape only (ADR 0004): a required attribute that is not set does not block a write. `is_required` and `required_when` define completeness, which the configuration engine checks when a record changes state. `core.missing_required_attributes(type_id, attributes)` returns the unconditionally required keys that are not set (blank text also counts as not set there).

Trade-off: a JSON bag with trigger validation instead of an EAV table. Reads, writes and filtering are one row and a GIN index (`attributes @> '{"k": "v"}'`), and the type stays in Postgres. The cost is that changing a definition does not revalidate existing rows; the configuration engine must migrate data when it changes a type incompatibly.

## Relationships

`relationship` is a typed directed edge (`source -> target`) with its own attribute bag and optional ordinal. Containment, membership in a system, document links, and inspection subjects are all just relationship types. The trigger enforces rules, cardinality, and cycle prevention for acyclic types, and serialises writes per relationship type with an advisory lock so concurrent inserts cannot form a cycle. Edges may cross projects inside a tenant.

## Tenant isolation

1. Every tenant-owned table has `tenant_id` and a single RLS policy `tenant_id = core.current_tenant_id()` for reads and writes. RLS is `FORCE`d, so table owners are filtered too.
2. Every foreign key between tenant-owned tables includes `tenant_id`, so a row cannot reference another tenant's row even when RLS is bypassed.
3. Validation functions run as the caller, so they only ever see the current tenant's configuration.

Runtime contract, per transaction:

```sql
SELECT set_config('app.tenant_id', $1, true);
SELECT set_config('app.principal_id', $2, true);  -- optional, stamps created_by / audit actor
```

Roles: `core_app` is the runtime role (no access to other tenants, cannot create tenants or directory links, cannot change the audit log). `core_platform_admin` has `BYPASSRLS` for onboarding and support. The app's login role should be granted `core_app`.

Sign-in happens before a tenant is known, so `core.resolve_directory_tenant(provider, external_tenant_id)` is a `SECURITY DEFINER` function that maps an external directory to an active tenant. `directory_link` is the one table not `FORCE`d, so that function's owner can read it.

## Audit

`audit_event` is an append-only log written by an `AFTER` trigger on every tenant-owned table (except counters and workflow history), with old and new row images, actor and transaction id.

## Migrations

Plain, numbered, forward-only SQL files in `packages/db/migrations`, each applied in one transaction. No runner is chosen yet; `scripts/test.sh` applies them with `psql`. CI runs it in the `db` job against a `postgres:16` service.

```
PGUSER=postgres bash packages/db/scripts/test.sh
```

The test applies all migrations to a fresh database, seeds two tenants with synthetic, neutral configuration, and asserts isolation, cross-tenant FK blocking, attribute validation, inheritance, workflow, relationships, classification, naming counters, files and audit. It needs a superuser connection because migrations create cluster roles.

## Open points

- Business-level isolation inside a tenant is enforced by memberships in the application, not by RLS. If two businesses in one tenant must be invisible to each other at the database level, add a second policy on `business_id`.
- Inspection checklists (item templates and per-item responses) are not modelled yet. They fit as an inspection entity type plus a `template` of kind checklist and child entities or an attribute bag of responses; decide when building the inspection module.
- Type definitions are not versioned. Changing a definition affects validation of future writes only.
- Hard deletes cascade. Records carry `archived_at` for soft deletion; the application should prefer it.
