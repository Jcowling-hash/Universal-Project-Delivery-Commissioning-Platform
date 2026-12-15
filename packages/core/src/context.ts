import type { OrganisationId, TenantId } from "./ids.js";

/**
 * Every request and job runs inside a tenant context. Data access is always
 * scoped by tenantId (enforced again in the database with row-level security).
 */
export interface TenantContext {
  readonly tenantId: TenantId;
  readonly organisationId: OrganisationId;
  /** Opaque principal id from the identity provider. */
  readonly actorId: string;
  /** Role keys the actor holds in the current scope, used by workflow role guards. */
  readonly roles?: readonly string[];
  /** Config pack versions resolved for this tenant, keyed by pack name. */
  readonly configVersions: Readonly<Record<string, string>>;
}
