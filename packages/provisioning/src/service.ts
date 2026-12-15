import type { ProjectId, TenantContext } from "@platform/core";
import type { SiteBlueprint } from "./blueprint.js";
import { executePlan, type StepResult, type WorkspacePort } from "./executor.js";
import { buildPlan, type ProvisioningPlan } from "./plan.js";
import type { ProvisioningStore, WorkspaceResource, WorkspaceResourceKind } from "./store.js";

export interface ProvisionRequest {
  readonly projectId: ProjectId;
  readonly blueprint: SiteBlueprint;
  /** Record context the blueprint templates are rendered against, e.g. { project: { code, name } }. */
  readonly context: Readonly<Record<string, unknown>>;
}

export interface ProvisioningReport {
  readonly plan: ProvisioningPlan;
  readonly results: readonly StepResult[];
  readonly ok: boolean;
  readonly counts: Readonly<Record<StepResult["outcome"], number>>;
}

/** A resolved place to put files: the provider's ids for the container plus the folder path. */
export interface WorkspaceLocation {
  readonly provider: string;
  readonly node: string;
  readonly containerExternalId: string;
  readonly folderPath: string;
  readonly details: Readonly<Record<string, string>>;
}

function resourceFor(projectId: ProjectId, provider: string, plan: ProvisioningPlan, r: StepResult): WorkspaceResource | undefined {
  const s = r.step;
  let kind: WorkspaceResourceKind;
  let node: string;
  let name: string;
  const metadata: Record<string, string> = { blueprint: plan.blueprintKey, ...(r.details ?? {}) };
  switch (s.kind) {
    case "ensureSite":
      kind = "site";
      node = "";
      name = s.title;
      metadata.slug = s.slug;
      break;
    case "ensureContainer":
      kind = s.containerKind;
      node = s.container;
      name = s.name;
      break;
    case "ensureFolder":
      kind = "folder";
      node = s.node;
      name = s.path;
      metadata.container = s.container;
      break;
    case "ensureColumn":
      return undefined;
  }
  if (r.outcome === "skipped") return undefined;
  return {
    projectId,
    provider,
    kind,
    node,
    name,
    status: r.outcome === "failed" ? "failed" : "ready",
    metadata,
    ...(r.externalId ? { externalId: r.externalId } : {}),
    ...(r.url ? { url: r.url } : {}),
    ...(r.error ? { statusDetail: r.error } : {}),
  };
}

/** Provisions a workspace for a project from a blueprint and records what was created. */
export class ProvisioningService {
  constructor(
    private readonly port: WorkspacePort,
    private readonly store: ProvisioningStore,
  ) {}

  plan(request: ProvisionRequest): ProvisioningPlan {
    return buildPlan(request.blueprint, request.context);
  }

  async provision(ctx: TenantContext, request: ProvisionRequest): Promise<ProvisioningReport> {
    const plan = this.plan(request);
    const results = await executePlan(ctx, plan, this.port);
    for (const r of results) {
      const resource = resourceFor(request.projectId, this.port.provider, plan, r);
      if (resource) await this.store.upsert(ctx, resource);
    }
    const counts = { created: 0, exists: 0, failed: 0, skipped: 0 };
    for (const r of results) counts[r.outcome] += 1;
    return { plan, results, ok: counts.failed === 0 && counts.skipped === 0, counts };
  }

  /** Where files for a configured node path go, once provisioned. */
  async locate(ctx: TenantContext, projectId: ProjectId, node: string): Promise<WorkspaceLocation | undefined> {
    const resources = (await this.store.list(ctx, projectId)).filter((r) => r.provider === this.port.provider && r.status === "ready");
    const target = resources.find((r) => r.node === node && r.kind !== "site");
    if (!target) return undefined;
    const containerKey = target.kind === "folder" ? target.metadata.container : target.node;
    const container = resources.find((r) => r.node === containerKey && (r.kind === "library" || r.kind === "list"));
    if (!container?.externalId) return undefined;
    return {
      provider: this.port.provider,
      node,
      containerExternalId: container.externalId,
      folderPath: target.kind === "folder" ? target.name : "",
      details: container.metadata,
    };
  }
}
