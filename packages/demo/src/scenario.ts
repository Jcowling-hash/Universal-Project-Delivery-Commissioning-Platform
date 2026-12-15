import type { RegisterView } from "@platform/config-engine";
import { RecordError, type EntityRecord } from "@platform/records";
import { createDemoPlatform, type DemoPlatform, type DemoTenant } from "./runtime.js";

export interface Check {
  readonly tenant: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface TenantReport {
  readonly tenant: string;
  readonly business: string;
  readonly pack: string;
  readonly project: { readonly reference: string; readonly name: string; readonly state: string | undefined };
  readonly site: { readonly url: string | undefined; readonly created: number; readonly existing: number; readonly libraries: readonly string[] };
  readonly records: Readonly<Record<string, number>>;
  readonly registers: readonly RegisterView[];
  readonly documents: readonly { readonly reference: string; readonly revision: string | undefined; readonly url: string | undefined }[];
  readonly refusals: readonly string[];
}

export interface DemoReport {
  readonly tenants: readonly TenantReport[];
  readonly checks: readonly Check[];
  readonly ok: boolean;
}

const bytes = (text: string) => new TextEncoder().encode(text);

class Recorder {
  readonly checks: Check[] = [];
  readonly refusals: string[] = [];
  constructor(private readonly tenant: string) {}

  check(name: string, ok: boolean, detail?: string): void {
    this.checks.push({ tenant: this.tenant, name, ok, ...(detail ? { detail } : {}) });
  }

  /** Expect the platform to refuse an action; records the reason it gave. */
  async refused(name: string, action: Promise<unknown>, reason: RegExp): Promise<void> {
    try {
      await action;
      this.check(name, false, "was allowed");
    } catch (e) {
      if (!(e instanceof RecordError)) throw e;
      this.refusals.push(`${name}: ${e.message}`);
      this.check(name, reason.test(e.message), e.message);
    }
  }
}

async function summarise(p: DemoPlatform, t: DemoTenant, project: EntityRecord, r: Recorder, provisioned: Awaited<ReturnType<DemoPlatform["provision"]>>): Promise<TenantReport> {
  const ctx = t.ctx("reporter");
  const children = await p.records.list(ctx, project.id);
  const counts: Record<string, number> = {};
  for (const c of children) counts[c.entityClass] = (counts[c.entityClass] ?? 0) + 1;
  const registerKeys = t.pack.inherited(project.type, "registers") ?? [];
  const registers = await Promise.all(registerKeys.map((k) => p.records.register(ctx, project.id, k)));
  const docs = (await p.documents.list(ctx, project.id)).map((d) => {
    const cur = p.documents.current(d);
    return { reference: d.reference, revision: cur?.revision, url: cur?.url };
  });
  const site = provisioned.results.find((x) => x.step.kind === "ensureSite");
  const libraries = provisioned.results.filter((x) => x.step.kind === "ensureContainer").map((x) => (x.step.kind === "ensureContainer" ? x.step.name : ""));
  const final = await p.records.get(ctx, project.id);
  return {
    tenant: t.id,
    business: t.name,
    pack: t.pack.ref,
    project: { reference: final.reference, name: final.name, state: final.state },
    site: { url: site?.url, created: provisioned.counts.created, existing: provisioned.counts.exists, libraries },
    records: counts,
    registers,
    documents: docs,
    refusals: r.refusals,
  };
}

/** Tenant 1: a fictional bike share operator rolling out docking stations. */
async function bikeShare(p: DemoPlatform): Promise<{ report: TenantReport; checks: Check[] }> {
  const t = p.tenants["tenant-bikes"]!;
  const r = new Recorder(t.id);
  const planner = t.ctx("planner-1", ["installer"]);
  const installer = t.ctx("installer-1", ["installer"]);
  const lead = t.ctx("lead-1", ["operations-lead"]);

  const project = await p.records.create(planner, { entityClass: "project", type: "network-rollout", name: "Harbour loop stage 1" });
  r.check("project reference generated from the pack's naming scheme", project.reference === "HB-NR001", project.reference);
  await r.refused("cannot start building without required project data", p.records.transition(planner, project.id, "start-build"), /City area is required/);
  await p.records.update(planner, project.id, { attributes: { city_area: "Harbour", launch_date: "2027-03-01" } });
  await p.records.transition(planner, project.id, "start-build");

  const provisioned = await p.provision(t, project);
  r.check("workspace provisioned (site created through Graph)", provisioned.ok && t.graph.site("hb-nr001") !== undefined, `${provisioned.counts.created} created`);
  const rerun = await p.provision(t, project);
  r.check("re-provisioning is idempotent", rerun.ok && rerun.counts.created === 0, `${rerun.counts.exists} already present`);

  const site1 = await p.records.create(planner, { entityClass: "location", type: "street-site", projectId: project.id, attributes: { street: "Quay Street", footpath_width: { value: 4.5, unit: "m" } } });
  const site2 = await p.records.create(planner, { entityClass: "location", type: "street-site", projectId: project.id, attributes: { street: "Pier Road" } });

  const imported = await p.assets.import(planner, project.id, [
    { type: "Dock", attributes: { dock_count: 12 }, relate: [{ relationship: "located-at", entityClass: "location", reference: site1.reference }] },
    { type: "Station", attributes: { dock_count: 18 }, relate: [{ relationship: "located-at", entityClass: "location", reference: site2.reference }] },
    { type: "Kiosk", attributes: { kiosk_model: "K2" } },
    { type: "Docking station", attributes: { dock_count: 2 } },
    { type: "Bench" },
  ]);
  r.check("import keeps good rows and reports bad ones", imported.filter((x) => x.ok).length === 3 && imported.filter((x) => !x.ok).length === 2, imported.flatMap((x) => x.errors).join(" | "));
  const [s1, s2, kiosk] = imported.filter((x) => x.ok).map((x) => x.record!);

  const cluster = await p.systems.create(planner, project.id, { type: "station-cluster", name: "Waterfront cluster" });
  for (const m of [s1!, s2!, kiosk!]) await p.systems.addMember(planner, cluster.id, m.id, "member-of");

  await r.refused("cannot mark installed while incomplete", p.records.transition(installer, s1!.id, "install"), /Installed on is required/);
  for (const s of [s1!, s2!]) {
    await p.records.update(installer, s.id, { attributes: { installed_on: "2027-01-15", installed_by: "installer-1" } });
    await p.records.transition(installer, s.id, "install");
  }
  await r.refused("cannot pass test without a reviewed passing check", p.records.transition(installer, s1!.id, "pass-test"), /passing acceptance check/);

  // First check on station 2 fails, a re-check passes.
  const checks: EntityRecord[] = [];
  for (const [s, torque] of [[s1!, 48], [s2!, 31]] as const) {
    const chk = await p.inspections.start(installer, { template: "station-acceptance", targetId: s.id });
    await p.inspections.respond(installer, chk.id, { docks_release: "pass", display_on: true, anchor_torque: torque });
    await p.records.transition(installer, chk.id, "submit");
    await p.records.transition(lead, chk.id, "review");
    checks.push(await p.records.get(lead, chk.id));
  }
  r.check("checks are scored from the template", checks[0]!.facts.outcome === "pass" && checks[1]!.facts.outcome === "fail", checks.map((c) => `${c.reference}=${String(c.facts.outcome)}`).join(", "));
  await r.refused("failed check blocks the station", p.records.transition(installer, s2!.id, "pass-test"), /passing acceptance check/);
  const recheck = await p.inspections.start(installer, { template: "station-acceptance", targetId: s2!.id });
  await p.inspections.respond(installer, recheck.id, { docks_release: "pass", display_on: true, anchor_torque: 52 });
  await p.records.transition(installer, recheck.id, "submit");
  await p.records.transition(lead, recheck.id, "review");

  for (const s of [s1!, s2!]) {
    await r.refused(`power source required before ${s.reference} is tested`, p.records.transition(installer, s.id, "pass-test"), /Power source is required/);
    await p.records.update(installer, s.id, { attributes: { power_source: "grid" } });
    await p.records.transition(installer, s.id, "pass-test");
  }
  await r.refused("installer cannot accept", p.records.transition(installer, s1!.id, "accept"), /operations-lead/);
  await r.refused("installer's own lead role still cannot accept own work", p.records.transition(t.ctx("installer-1", ["operations-lead"]), s1!.id, "accept"), /installer cannot accept/);
  for (const s of [s1!, s2!]) await p.records.transition(lead, s.id, "accept");
  await p.records.transition(lead, kiosk!.id, "cancel", { comment: "Moved to stage 2" });

  const summary = await p.systems.summary(lead, cluster.id, "member-of");
  r.check("cluster reports complete when every member is accepted or cancelled", summary.complete, JSON.stringify(summary.byCategory));

  const permit = await p.documents.create(planner, project.id, { type: "street-permit", name: "Quay Street footpath permit", attributes: { issuer: "City council", permit_expiry: "2028-01-31" } });
  await p.documents.addRevision(planner, permit.id, { revision: "A", fileName: "permit.pdf", content: bytes("permit A"), mediaType: "application/pdf" });
  const { revision } = await p.documents.addRevision(planner, permit.id, { revision: "B", fileName: "permit.pdf", content: bytes("permit B") });
  const cert = await p.documents.create(lead, project.id, { type: "test-certificate", name: "Stage 1 acceptance certificate", attributes: { issuer: "Harbourline" } });
  await p.documents.addRevision(lead, cert.id, { fileName: "certificate.pdf", content: bytes("certificate") });
  for (const s of [s1!, s2!]) await p.records.link(lead, "certifies", cert.id, s.id);
  const drive = t.graph.site("hb-nr001")!.lists.find((l) => l.displayName === "HB-NR001 Records")!.driveId!;
  const stored = t.graph.item(drive, `Permits/${permit.reference} rev B.pdf`);
  r.check("document files land in the configured library folder with column values", stored?.fields.revision === "B" && stored.fields.issuer === "City council", revision.url);
  r.check("earlier revisions are kept", t.graph.item(drive, `Permits/${permit.reference} rev A.pdf`) !== undefined);

  await r.refused("cannot go live without the operations lead", p.records.transition(planner, project.id, "go-live"), /operations-lead/);
  const live = await p.records.transition(lead, project.id, "go-live");
  r.check("project goes live once every item and check is finished", live.state === "live");

  return { report: await summarise(p, t, project, r, provisioned), checks: r.checks };
}

/** Tenant 2: the config engine's fictional orchard business, with a pre-created site. */
async function orchard(p: DemoPlatform): Promise<{ report: TenantReport; checks: Check[] }> {
  const t = p.tenants["tenant-orchard"]!;
  const r = new Recorder(t.id);
  const crew = t.ctx("crew-1", ["field-crew"]);
  const manager = t.ctx("manager-1", ["estate-manager"]);

  const project = await p.records.create(manager, {
    entityClass: "project",
    type: "orchard-establishment",
    name: "North slope planting",
    attributes: { client_name: "Fernhollow Estate", season: "winter", planted_area: { value: 3.2, unit: "ha" } },
    naming: { client: { code: "fho" } },
  });
  r.check("project reference generated from the pack's naming scheme", project.reference === "FHO-OE001", project.reference);
  await p.records.transition(manager, project.id, "approve");
  await p.records.transition(manager, project.id, "start");

  const refused = await p.provision(t, project);
  r.check("site creation is off for this directory, so provisioning waits for the site", !refused.ok && /creation is disabled/.test(refused.results[0]?.error ?? ""), refused.results[0]?.error);
  t.graph.addSite("fho-oe001", "FHO-OE001 North slope planting");
  const provisioned = await p.provision(t, project);
  r.check("workspace provisioned into the pre-created site", provisioned.ok, `${provisioned.counts.created} created`);

  const block = await p.records.create(manager, { entityClass: "location", type: "orchard-block", projectId: project.id, attributes: { area: { value: 1.5, unit: "ha" }, soil: "loam" } });
  const rows = await p.assets.import(crew, project.id, [
    { type: "Row of trees", attributes: { cultivar: "copperbell", tree_count: 120, block: block.id }, naming: { area: { code: "PLT" } }, relate: [{ relationship: "located-in", entityClass: "location", reference: block.reference }] },
    { type: "Planting row", attributes: { cultivar: "winter-gold", tree_count: 95, block: block.id }, naming: { area: { code: "PLT" } }, relate: [{ relationship: "located-in", entityClass: "location", reference: block.reference }] },
  ]);
  const [row1, row2] = rows.map((x) => x.record!);
  r.check("rows imported through type aliases", rows.every((x) => x.ok), rows.map((x) => x.record?.reference).join(", "));
  const drip = await p.assets.create(crew, project.id, { type: "drip-zone", reference: "IRR-1042", attributes: { emitter_count: 240, block: block.id } });
  r.check("supplier-issued tags are kept exactly as issued", drip.reference === "IRR-1042");
  await r.refused("supplier tags must still be unique in the project", p.assets.create(crew, project.id, { type: "drip-zone", reference: "IRR-1042", attributes: { emitter_count: 1, block: block.id } }), /already used/);

  for (const row of [row1!, row2!]) {
    await p.records.update(crew, row.id, { attributes: { installed_on: "2027-06-20", installed_by: "crew-1" } });
    await p.records.transition(crew, row.id, "install");
    const chk = await p.inspections.start(crew, { template: "row-planting", targetId: row.id });
    await p.inspections.respond(crew, chk.id, { trees_planted: 110, graft_union_height: 8, stakes_secure: "pass", emitter_each_tree: true });
    await p.records.transition(crew, chk.id, "submit");
    await p.records.transition(manager, chk.id, "review");
  }
  await r.refused("rootstock is required before verification", p.records.transition(crew, row1!.id, "verify"), /Rootstock is required/);
  for (const row of [row1!, row2!]) {
    await p.records.update(crew, row.id, { attributes: { rootstock: "M9" } });
    await p.records.transition(crew, row.id, "verify");
    await p.records.transition(manager, row.id, "accept");
  }
  await r.refused("cannot hand over with open items", p.records.transition(manager, project.id, "hand-over"), /All items must be accepted/);
  await p.records.transition(manager, drip.id, "remove", { comment: "Zone redesigned" });

  const doc = await p.documents.create(crew, project.id, { type: "orchard-document", name: "Planting record", attributes: { doc_kind: "report" }, naming: { doc: { kind: "report" } }, location: "inspection-records/planting" });
  await p.documents.addRevision(crew, doc.id, { revision: "1", fileName: "planting.pdf", content: bytes("planting record") });
  r.check("document number follows the orchard naming scheme", doc.reference === "FHO-OE001-REPO-001", doc.reference);

  const handed = await p.records.transition(manager, project.id, "hand-over");
  r.check("project handed over once every item is finished", handed.state === "handed-over");
  return { report: await summarise(p, t, project, r, provisioned), checks: r.checks };
}

/** Runs both synthetic businesses on one platform instance and checks isolation between them. */
export async function runDemo(): Promise<DemoReport> {
  const p = await createDemoPlatform();
  const a = await bikeShare(p);
  const b = await orchard(p);
  const iso: Check[] = [];
  const bikes = p.tenants["tenant-bikes"]!;
  const orchardTenant = p.tenants["tenant-orchard"]!;
  const bikeProjects = await p.records.store.query(bikes.ctx("auditor"), { projectId: null });
  const orchardProjects = await p.records.store.query(orchardTenant.ctx("auditor"), { projectId: null });
  iso.push({ tenant: "platform", name: "each tenant sees only its own projects", ok: bikeProjects.length === 1 && orchardProjects.length === 1 && bikeProjects[0]!.id !== orchardProjects[0]!.id });
  let crossRead = false;
  try {
    await p.records.get(orchardTenant.ctx("auditor"), bikeProjects[0]!.id);
    crossRead = true;
  } catch {
    // Expected: the record is invisible to the other tenant.
  }
  iso.push({ tenant: "platform", name: "a tenant cannot read another tenant's record by id", ok: !crossRead });
  iso.push({ tenant: "platform", name: "each tenant's files stay in its own directory", ok: bikes.graph.sites.size === 1 && orchardTenant.graph.sites.size === 1 && bikes.graph.hostname !== orchardTenant.graph.hostname });
  const checks = [...a.checks, ...b.checks, ...iso];
  return { tenants: [a.report, b.report], checks, ok: checks.every((c) => c.ok) };
}
