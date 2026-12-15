import type { ProjectId, TenantContext } from "@platform/core";

export type WorkspaceResourceKind = "site" | "library" | "list" | "folder";

/**
 * A provisioned resource. Mirrors core.external_resource: provider,
 * resource_kind, external_id, url, status, status_detail, metadata.
 */
export interface WorkspaceResource {
  readonly projectId: ProjectId;
  readonly provider: string;
  readonly kind: WorkspaceResourceKind;
  /** Configured node path ("container/folder"), or "" for the site. */
  readonly node: string;
  readonly name: string;
  readonly externalId?: string;
  readonly url?: string;
  readonly status: "ready" | "failed";
  readonly statusDetail?: string;
  readonly metadata: Readonly<Record<string, string>>;
}

/** Persistence for provisioned resources. The database implementation writes core.external_resource. */
export interface ProvisioningStore {
  upsert(ctx: TenantContext, resource: WorkspaceResource): Promise<void>;
  list(ctx: TenantContext, projectId: ProjectId): Promise<readonly WorkspaceResource[]>;
}

export class InMemoryProvisioningStore implements ProvisioningStore {
  private readonly rows = new Map<string, WorkspaceResource>();

  private key(ctx: TenantContext, r: Pick<WorkspaceResource, "projectId" | "provider" | "kind" | "node">): string {
    return [ctx.tenantId, r.projectId, r.provider, r.kind, r.node].join("|");
  }

  async upsert(ctx: TenantContext, resource: WorkspaceResource): Promise<void> {
    this.rows.set(this.key(ctx, resource), resource);
  }

  async list(ctx: TenantContext, projectId: ProjectId): Promise<readonly WorkspaceResource[]> {
    const prefix = `${ctx.tenantId}|${projectId}|`;
    return [...this.rows.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
  }
}
