# @platform/demo

Validates the platform with synthetic data only. Two fictional, unrelated businesses run on one platform instance, each as its own tenant with its own configuration pack and its own (fake) Microsoft 365 directory:

| Tenant | Pack | What happens |
|---|---|---|
| Harbourline Bike Share | `packs/bike-share` | Rollout project, street sites, station/kiosk import with bad rows, a cluster system, acceptance checks (one fails, re-check passes), permits and a certificate filed to SharePoint, go-live gated on open items. Site created through Graph. |
| Fernhollow Orchards | config engine fixture `demo-orchard` | Planting project, tree rows imported by alias, a supplier-tagged item kept as issued, planting checks, a report filed, handover gated on open items. Site must pre-exist (creation disabled for this directory). |

Every step is checked (references, refusals and their reasons, register contents, files and column values in the workspace, tenant isolation). `pnpm build && pnpm --filter @platform/demo demo` prints the report; `pnpm --filter @platform/demo test` runs it as a test, together with a guard that no demo vocabulary appears in the runtime source.

Microsoft Graph is simulated by `FakeGraph`. Nothing here talks to a real tenant.
