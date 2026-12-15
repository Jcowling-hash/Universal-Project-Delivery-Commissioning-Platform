import { fileURLToPath } from "node:url";
import { EngineConfigProvider, loadPackFromDirectory, PackRegistry, PackValidationError, TenantConfigResolver, type ConfigPack } from "@platform/config-engine";
import { asId, TenantFileStore, type FileStore, type TenantContext } from "@platform/core";
import { AssetsModule } from "@platform/module-assets";
import { DocumentsModule } from "@platform/module-documents";
import { InspectionsModule, inspectionOutcomeFact } from "@platform/module-inspections";
import { SystemsModule } from "@platform/module-systems";
import {
  blueprintFromDocumentStructure,
  FakeGraph,
  GraphClient,
  GraphFileStore,
  GraphWorkspacePort,
  InMemoryProvisioningStore,
  ProvisioningService,
  StaticTokenProvider,
} from "@platform/provisioning";
import { InMemoryRecordStore, openItemsFact, RecordService, type EntityRecord } from "@platform/records";

/** Synthetic pack directories. The second pack is the config engine's own fixture. */
export const PACK_DIRS = {
  bikeShare: fileURLToPath(new URL("../packs/bike-share/", import.meta.url)),
  orchard: fileURLToPath(new URL("../../config-engine/fixtures/packs/demo-orchard/", import.meta.url)),
} as const;

/** One synthetic tenant: its own directory (a fake Microsoft 365 tenant) and its own provisioning. */
export interface DemoTenant {
  readonly id: string;
  readonly name: string;
  readonly pack: ConfigPack;
  readonly graph: FakeGraph;
  readonly provisioning: ProvisioningService;
  readonly files: FileStore;
  ctx(actorId: string, roles?: readonly string[]): TenantContext;
}

export interface DemoPlatform {
  readonly records: RecordService;
  readonly assets: AssetsModule;
  readonly systems: SystemsModule;
  readonly documents: DocumentsModule;
  readonly inspections: InspectionsModule;
  readonly tenants: Readonly<Record<string, DemoTenant>>;
  /** Provision the project's workspace from its type's document structure. */
  provision(tenant: DemoTenant, project: EntityRecord): ReturnType<ProvisioningService["provision"]>;
}

const now = () => new Date();

/**
 * Wires the whole platform in memory: one record runtime shared by every
 * tenant, each tenant bound to its own pack and its own fake Microsoft 365
 * directory. Swap the in-memory stores and FakeGraph for real ones and the
 * wiring stays the same.
 */
export async function createDemoPlatform(): Promise<DemoPlatform> {
  const registry = new PackRegistry();
  const resolver = new TenantConfigResolver(registry);
  const config = new EngineConfigProvider(resolver);
  const records = new RecordService(config, new InMemoryRecordStore(), { factProviders: [openItemsFact(), inspectionOutcomeFact()], now });

  const tenants: Record<string, DemoTenant> = {};
  const addTenant = async (id: string, name: string, dir: string, siteCreation: "create-beta" | "require-existing") => {
    const loaded = await loadPackFromDirectory(dir);
    if (!loaded.pack) throw new PackValidationError(dir, loaded.issues);
    const pack = registry.register(loaded.pack);
    await resolver.bind({ tenantId: id }, { [pack.id]: pack.version });
    const graph = new FakeGraph(`${id}.collab.example`);
    const client = new GraphClient({ tokens: new StaticTokenProvider(`token-${id}`), fetch: graph.fetch, sleep: async () => {} });
    const port = new GraphWorkspacePort({ client, hostname: graph.hostname, siteCreation, sleep: async () => {} });
    const provisioning = new ProvisioningService(port, new InMemoryProvisioningStore());
    tenants[id] = {
      id,
      name,
      pack,
      graph,
      provisioning,
      files: new GraphFileStore(client, provisioning),
      ctx: (actorId, roles = []) => ({
        tenantId: asId<"tenant">(id),
        organisationId: asId<"organisation">(`${id}-business`),
        actorId,
        roles,
        configVersions: {},
      }),
    };
  };
  await addTenant("tenant-bikes", "Harbourline Bike Share", PACK_DIRS.bikeShare, "create-beta");
  await addTenant("tenant-orchard", "Fernhollow Orchards", PACK_DIRS.orchard, "require-existing");

  const files = new TenantFileStore((ctx) => {
    const t = tenants[ctx.tenantId];
    if (!t) throw new Error(`Tenant ${ctx.tenantId} has no file store`);
    return t.files;
  });

  return {
    records,
    assets: new AssetsModule(records),
    systems: new SystemsModule(records),
    documents: new DocumentsModule(records, files, now),
    inspections: new InspectionsModule(records),
    tenants,
    async provision(tenant, project) {
      const key = tenant.pack.inherited(project.type, "documentStructure");
      if (!key) throw new Error(`Project type ${project.type} has no document structure`);
      const blueprint = blueprintFromDocumentStructure(tenant.pack.get("DocumentStructure", key));
      return tenant.provisioning.provision(tenant.ctx("provisioner"), {
        projectId: asId<"project">(project.id),
        blueprint,
        context: { project: { id: project.id, ref: project.reference, code: project.reference, name: project.name } },
      });
    },
  };
}
