# ADR 0005: Workspace provisioning from document structures

Status: Proposed (2026-12-15)

## Context

Each project gets a collaboration workspace (a SharePoint site in Microsoft 365) holding its documents. What the workspace contains differs per business and project type, so it must come from configuration. The skeleton had a separate `WorkspaceBlueprint` format in `@platform/provisioning` that overlapped the config engine's `DocumentStructure` kind. ADR 0004 makes PostgreSQL the system of record, so the workspace holds files, not registers.

## Decision

1. **One configuration source.** `DocumentStructure` (config engine 1.2) gains an optional `site` section (title, slug, description templates; `collaboration` or `publishing` template; locale). `@platform/provisioning` derives its `SiteBlueprint` from it with `blueprintFromDocumentStructure`. There is no second blueprint format in packs.
2. **Plans are pure and idempotent.** `buildPlan(blueprint, context)` renders templates with the naming grammar, makes names safe, rejects collisions, and emits ordered `ensure*` steps plus a map of configured node paths (`library-key/folder-key`) to locations. Re-running a plan is always safe.
3. **Ports per provider.** `WorkspacePort` applies steps; `GraphWorkspacePort` implements it over Microsoft Graph v1.0 for one directory. `FileStore` (in `@platform/core`) stores files; `GraphFileStore` uploads into provisioned locations, sets library columns from metadata and never overwrites (revisions get distinct names).
4. **Per-tenant credentials.** Each platform tenant links its own Entra directory (`core.directory_link`). `ClientCredentialsTokenProvider` runs the client credentials flow with a certificate (preferred) or secret. Secrets are never stored in the database; settings hold a reference to the secret store.
5. **Site creation is opt-in.** Microsoft Graph creates sites only through `POST /beta/sites`, which Microsoft does not support for production. The adapter defaults to `require-existing` (the site must exist, created by the tenant's own process) and creates sites only when a directory is configured with `create-beta`.
6. **What was provisioned is recorded** through `ProvisioningStore`, shaped like `core.external_resource` (provider, kind, external id, url, status, metadata such as drive ids). File locations are resolved from those records, not re-discovered.

## Consequences

* Packs describe workspaces once; changing the structure and re-running provisioning adds what is missing and never deletes.
* Lists are still supported as containers but registers stay in the platform (ADR 0004).
* Throttling (429) and transient errors are retried with `Retry-After`. Large files go through upload sessions.
* `FakeGraph` models the Graph endpoints used, for tests and the synthetic demo. It is not a substitute for a test against a real tenant, which still needs doing before production use. [Assumed] app registration with `Sites.FullControl.All` (or `Sites.Selected` plus per-site grants) application permission.
* Not yet built: renaming or removing resources when a structure changes, permission groups per site, a database-backed `ProvisioningStore`.
