import type { TenantContext } from "@platform/core";
import type { ColumnBlueprint } from "../blueprint.js";
import type { StepOutcome, WorkspacePort } from "../executor.js";
import type { ProvisioningStep } from "../plan.js";
import { encodePath, GraphError, type GraphClient } from "./client.js";

export const GRAPH_PROVIDER = "microsoft-graph";

export interface GraphWorkspaceOptions {
  readonly client: GraphClient;
  /** SharePoint host of the directory, e.g. "example.sharepoint.com". */
  readonly hostname: string;
  /** Managed path sites are created under. Default "sites". */
  readonly managedPath?: string;
  /**
   * create-beta: create missing sites with POST /beta/sites (Microsoft marks
   * beta as unsupported for production). require-existing: fail when the site
   * is missing, so sites are created by the tenant's own process.
   */
  readonly siteCreation?: "create-beta" | "require-existing";
  /** Owner for new sites (an email or user principal name). */
  readonly siteOwner?: string;
  readonly pollIntervalMs?: number;
  readonly pollTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface Site {
  id: string;
  webUrl?: string;
}
interface List {
  id: string;
  displayName: string;
  webUrl?: string;
}
interface DriveItem {
  id: string;
  name: string;
  webUrl?: string;
  folder?: unknown;
}

/** Column definition body for Graph from a blueprint column. */
export function graphColumn(column: ColumnBlueprint): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: column.name,
    displayName: column.displayName,
    required: column.required ?? false,
    enforceUniqueValues: false,
    indexed: false,
  };
  switch (column.kind) {
    case "text":
      body.text = { allowMultipleLines: false, maxLength: 255 };
      break;
    case "note":
      body.text = { allowMultipleLines: true, textType: "plain" };
      break;
    case "number":
      body.number = {};
      break;
    case "boolean":
      body.boolean = {};
      break;
    case "dateTime":
      body.dateTime = { format: column.dateOnly ? "dateOnly" : "dateTime" };
      break;
    case "choice":
      body.choice = { allowTextEntry: false, choices: [...(column.choices ?? [])], displayAs: "dropDownMenu" };
      break;
  }
  return body;
}

/**
 * WorkspacePort over Microsoft Graph for one directory. Each step looks the
 * resource up first and only creates it when missing, so re-running is safe.
 */
export class GraphWorkspacePort implements WorkspacePort {
  readonly provider = GRAPH_PROVIDER;
  private readonly sites = new Map<string, Site>();
  private readonly containers = new Map<string, { list: List; driveId?: string }>();
  private readonly client: GraphClient;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: GraphWorkspaceOptions) {
    this.client = options.client;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private sitePath(slug: string): string {
    return `/sites/${this.options.hostname}:/${this.options.managedPath ?? "sites"}/${encodeURIComponent(slug)}`;
  }

  async apply(_ctx: TenantContext, siteSlug: string, step: ProvisioningStep): Promise<StepOutcome> {
    switch (step.kind) {
      case "ensureSite":
        return this.ensureSite(step);
      case "ensureContainer":
        return this.ensureContainer(siteSlug, step);
      case "ensureColumn":
        return this.ensureColumn(siteSlug, step.container, step.column);
      case "ensureFolder":
        return this.ensureFolder(siteSlug, step.container, step.path);
    }
  }

  private async site(slug: string): Promise<Site> {
    const cached = this.sites.get(slug);
    if (cached) return cached;
    const site = await this.client.find<Site>(this.sitePath(slug));
    if (!site) throw new Error(`Site "${slug}" does not exist; run ensureSite first`);
    this.sites.set(slug, site);
    return site;
  }

  private async ensureSite(step: Extract<ProvisioningStep, { kind: "ensureSite" }>): Promise<StepOutcome> {
    const existing = await this.client.find<Site>(this.sitePath(step.slug));
    if (existing) {
      this.sites.set(step.slug, existing);
      return { outcome: "exists", externalId: existing.id, ...(existing.webUrl ? { url: existing.webUrl } : {}) };
    }
    if ((this.options.siteCreation ?? "require-existing") !== "create-beta") {
      throw new Error(`Site "${step.slug}" does not exist and site creation is disabled for this directory`);
    }
    const webUrl = `https://${this.options.hostname}/${this.options.managedPath ?? "sites"}/${step.slug}`;
    const res = await this.client.request("POST", "/sites", {
      version: "beta",
      body: {
        name: step.title,
        webUrl,
        template: step.template === "publishing" ? "sitepagepublishing" : "sts",
        shareByEmailEnabled: false,
        ...(step.description ? { description: step.description } : {}),
        ...(step.locale ? { locale: step.locale } : {}),
        ...(this.options.siteOwner ? { ownerIdentityToResolve: { email: this.options.siteOwner } } : {}),
      },
    });
    const monitor = res.headers.get("location");
    if (res.status === 202 && monitor) await this.waitForOperation(monitor);
    const created = await this.client.find<Site>(this.sitePath(step.slug));
    if (!created) throw new Error(`Site "${step.slug}" was requested but is not available yet`);
    this.sites.set(step.slug, created);
    return { outcome: "created", externalId: created.id, ...(created.webUrl ? { url: created.webUrl } : {}) };
  }

  private async waitForOperation(monitorUrl: string): Promise<void> {
    const deadline = Date.now() + (this.options.pollTimeoutMs ?? 300_000);
    for (;;) {
      const { body } = await this.client.request<{ status?: string; error?: { message?: string } }>("GET", monitorUrl, { absolute: true });
      const status = (body.status ?? "").toLowerCase();
      if (status === "succeeded" || status === "completed") return;
      if (status === "failed") throw new Error(`Site creation failed: ${body.error?.message ?? "no detail"}`);
      if (Date.now() > deadline) throw new Error("Timed out waiting for site creation");
      await this.sleep(this.options.pollIntervalMs ?? 5000);
    }
  }

  private async container(slug: string, key: string): Promise<{ list: List; driveId?: string }> {
    const c = this.containers.get(`${slug}|${key}`);
    if (!c) throw new Error(`Container "${key}" has not been ensured in site "${slug}"`);
    return c;
  }

  private async ensureContainer(slug: string, step: Extract<ProvisioningStep, { kind: "ensureContainer" }>): Promise<StepOutcome> {
    const site = await this.site(slug);
    const lists = await this.client.list<List>(`/sites/${site.id}/lists?$select=id,displayName,webUrl`);
    let list = lists.find((l) => l.displayName.toLowerCase() === step.name.toLowerCase());
    let outcome: StepOutcome["outcome"] = "exists";
    if (!list) {
      list = (
        await this.client.request<List>("POST", `/sites/${site.id}/lists`, {
          body: {
            displayName: step.name,
            ...(step.description ? { description: step.description } : {}),
            list: { template: step.containerKind === "library" ? "documentLibrary" : "genericList" },
          },
        })
      ).body;
      outcome = "created";
    }
    const details: Record<string, string> = { siteId: site.id, listId: list.id };
    let driveId: string | undefined;
    if (step.containerKind === "library") {
      driveId = (await this.client.request<{ id: string }>("GET", `/sites/${site.id}/lists/${list.id}/drive?$select=id`)).body.id;
      details.driveId = driveId;
    }
    this.containers.set(`${slug}|${step.container}`, { list, ...(driveId ? { driveId } : {}) });
    return { outcome, externalId: list.id, ...(list.webUrl ? { url: list.webUrl } : {}), details };
  }

  private async ensureColumn(slug: string, containerKey: string, column: ColumnBlueprint): Promise<StepOutcome> {
    const site = await this.site(slug);
    const { list } = await this.container(slug, containerKey);
    const columns = await this.client.list<{ id: string; name: string }>(`/sites/${site.id}/lists/${list.id}/columns?$select=id,name`);
    const existing = columns.find((c) => c.name.toLowerCase() === column.name.toLowerCase());
    if (existing) return { outcome: "exists", externalId: existing.id };
    const created = await this.client.request<{ id: string }>("POST", `/sites/${site.id}/lists/${list.id}/columns`, { body: graphColumn(column) });
    return { outcome: "created", externalId: created.body.id };
  }

  private async ensureFolder(slug: string, containerKey: string, path: string): Promise<StepOutcome> {
    const { driveId } = await this.container(slug, containerKey);
    if (!driveId) throw new Error(`Container "${containerKey}" is not a library; folders need a library`);
    const segments = path.split("/").filter(Boolean);
    let parent = "";
    let item: DriveItem | undefined;
    let outcome: StepOutcome["outcome"] = "exists";
    for (const segment of segments) {
      const current = parent ? `${parent}/${segment}` : segment;
      item = await this.client.find<DriveItem>(`/drives/${driveId}/root:/${encodePath(current)}`);
      if (!item) {
        const childrenPath = parent ? `/drives/${driveId}/root:/${encodePath(parent)}:/children` : `/drives/${driveId}/root/children`;
        try {
          item = (
            await this.client.request<DriveItem>("POST", childrenPath, {
              body: { name: segment, folder: {}, "@microsoft.graph.conflictBehavior": "fail" },
            })
          ).body;
          outcome = "created";
        } catch (e) {
          // Created concurrently by another run: read it back.
          if (!(e instanceof GraphError && e.status === 409)) throw e;
          item = await this.client.find<DriveItem>(`/drives/${driveId}/root:/${encodePath(current)}`);
          if (!item) throw e;
        }
      } else if (!item.folder) {
        throw new Error(`"${current}" exists but is not a folder`);
      }
      parent = current;
    }
    if (!item) throw new Error("Empty folder path");
    return { outcome, externalId: item.id, ...(item.webUrl ? { url: item.webUrl } : {}), details: { driveId } };
  }
}
