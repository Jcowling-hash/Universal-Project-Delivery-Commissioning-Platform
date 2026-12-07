# ADR 0001: Platform architecture and stack

Status: Proposed (2026-12-07)

## Context

The platform must serve several independent businesses, each with one or more Microsoft 365 tenants, without any business, industry, discipline, equipment classification, naming convention, workflow or document structure in its core code. A business we have never seen should be able to onboard with configuration alone.

## Decision

### Stack

| Concern | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript (strict), Node 22 LTS, ESM | One language across API, engines, provisioning and web. |
| API | NestJS 12 | Module system maps cleanly to platform modules; DI keeps ports swappable. |
| Database | PostgreSQL 16 | Relational core plus JSONB for configuration-defined attributes. Schema and migrations: see [data model](../data-model.md). |
| Web | React 19 + Vite | Shell renders navigation and forms from the modules and configuration the API reports. |
| M365 integration | Microsoft Graph | SharePoint sites, libraries, lists and columns via Graph. |
| Tests | Vitest, node:test for tooling | |

### Layers and dependency direction

```
apps/web ──HTTP──▶ apps/api ──▶ packages/modules/* ──▶ packages/core
                        │                                  ▲
                        ├──▶ packages/config-engine ───────┤ (implements ConfigProvider)
                        ├──▶ packages/provisioning ────────┤ (WorkspacePort, Graph adapter)
                        └──▶ packages/db ──────────────────┘
```

* `packages/core` holds ids, the tenant context, the configurable record shape, the module contract and **ports** (interfaces) such as `ConfigProvider`. It has no runtime dependencies and knows nothing about any business.
* Modules (`assets`, `systems`, `documents`, `inspections`) depend only on `core`. They never import each other; cross-module links are `RecordLink`s whose types are configured.
* `config-engine` implements `ConfigProvider`: loads, validates (JSON Schema 2020-12) and resolves versioned configuration packs.
* `provisioning` turns a configured workspace blueprint into an ordered, idempotent plan of "ensure" steps and executes it through `WorkspacePort`. The Graph adapter is one implementation; tests use fakes.
* `apps/api` wires implementations to ports and is the only place that knows about all packages.

### Everything business-shaped is configuration

Configuration packs define project types, disciplines, record types (asset classes, system types, document types, inspection types), attribute schemas, naming rules, relationship types, registers, workflows and checklists, and workspace blueprints. Packs are versioned and immutable once published. Resolution order: platform defaults (generic only) < organisation pack < project-type overrides. A project pins the pack versions it was created with. The default templates shipped in this repository use synthetic, neutral content only.

### Multi-tenancy

* **Tenant** is the data isolation boundary (one customer account). Every row carries `tenant_id`; PostgreSQL row-level security enforces it using a per-transaction session setting, so a missed `WHERE` clause cannot leak data.
* **Organisation** is a business inside a tenant. A tenant can run several organisations, each with its own configuration packs.
* An organisation connects one or more **M365 directories**. **[Assumed]** One multi-tenant Entra ID app registration, admin consent per directory, app-only Graph access with a certificate for provisioning, delegated access for user actions.
* Every request and job runs inside a `TenantContext` (tenant, organisation, actor, resolved config versions).

The exact entity names and tables are owned by the [data model](../data-model.md); if they differ from the terms above, the data model wins and this ADR gets a superseding note.

### Configurable records

Module items are `PlatformRecord`s: fixed columns for identity, tenancy, project, owning module, configured type key and generated reference, plus JSONB attributes validated against the type's configured schema. Relationships are typed `RecordLink`s. This keeps the schema stable while letting each business define its own classifications and fields.

## Consequences

* New businesses, industries and disciplines need no code change, only a configuration pack.
* JSONB attributes trade some query ergonomics for flexibility; frequently filtered attributes may need generated columns or indexes defined per pack later.
* Validation lives in two places (config engine at write time, database constraints for structural rules); both must stay generic.

## Assumptions to confirm

* **[Assumed]** Hosting on Azure (Container Apps or App Service plus Azure Database for PostgreSQL Flexible Server), close to the M365 tenants. Nothing in the code depends on it yet.
* **[Assumed]** Workflows (QA, commissioning, inspections) start as configuration-defined state machines evaluated in-process; a durable workflow engine is evaluated only if long-running orchestration demands it.
* **[Assumed]** Identity via Entra ID OIDC for staff users; external participants (other businesses on a project) via Entra B2B guests first.
* **[Assumed]** ORM and migration runner deferred. Migrations are plain, numbered, forward-only SQL files.
