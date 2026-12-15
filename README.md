# Universal Project Delivery & Commissioning Platform

Multi-tenant platform for project delivery, quality, inspection and commissioning work. The core is business-neutral: project types, disciplines, classifications, naming rules, workflows, registers and workspace structures all come from configuration packs loaded per organisation.

Architecture: [docs/adr](docs/adr/README.md).

## Layout

| Path | Package | Purpose |
| --- | --- | --- |
| `packages/core` | `@platform/core` | Ids, tenant context, configurable records, module contract, ports |
| `packages/config-engine` | `@platform/config-engine` | Loads, validates and resolves configuration packs |
| `packages/db` | `@platform/db` | PostgreSQL schema and migrations |
| `packages/records` | `@platform/records` | Record runtime: typed records, naming, workflow with completeness, relationships, registers, history |
| `packages/provisioning` | `@platform/provisioning` | Workspace provisioning from document structures and file storage (SharePoint via Microsoft Graph) |
| `packages/modules/*` | `@platform/module-*` | Assets, systems, documents, inspections, built on the record runtime |
| `packages/demo` | `@platform/demo` | Synthetic demonstration: two unrelated fictional businesses end to end |
| `apps/api` | `@platform/api` | NestJS HTTP API |
| `apps/web` | `@platform/web` | React web client |
| `tools/generic-terms` | | Check that fails on business-specific terms in core |

## Getting started

Requires Node 22.12+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm run ci          # lint, terms check, typecheck, build, test
pnpm --filter @platform/api build && pnpm --filter @platform/api start   # http://localhost:3000/api/health
pnpm --filter @platform/web dev
pnpm build && pnpm --filter @platform/demo demo   # synthetic end-to-end run, prints a markdown report
```

## Keeping the core generic

`pnpm run lint` fails if an industry, discipline or equipment term appears under `packages/` or `apps/`. Business names and prefixes go in `tools/generic-terms/terms.local.json` (gitignored) and the `GENERIC_TERMS_EXTRA` CI secret, never in the repository. See [ADR 0002](docs/adr/0002-generic-terms-enforcement.md).
