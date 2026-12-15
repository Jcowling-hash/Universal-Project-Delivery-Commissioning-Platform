import type { ModuleDescriptor, TenantContext } from "@platform/core";
import { RecordError, type CreateRecordInput, type Edge, type EntityRecord, type RecordService } from "@platform/records";

export const MODULE_KEY = "assets";
/** Entity class this module manages; configuration binds asset types to it. */
export const ENTITY_CLASS = "asset";

export const descriptor: ModuleDescriptor = {
  key: MODULE_KEY,
  displayName: "Assets",
  version: "0.1.0",
  configSections: ["EntityType", "NamingScheme", "Workflow", "Taxonomy", "RelationshipType", "Register"],
};

export type NewAsset = Omit<CreateRecordInput, "entityClass" | "projectId">;

/** One row of an asset import. The type is matched by key, label, code or alias. */
export interface AssetImportRow {
  readonly type: string;
  readonly reference?: string;
  readonly name?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly classifications?: Readonly<Record<string, string>>;
  readonly naming?: Readonly<Record<string, unknown>>;
  /** Relate the new asset to an existing record by reference, e.g. a location. */
  readonly relate?: readonly { readonly relationship: string; readonly entityClass: string; readonly reference: string }[];
}

export interface AssetImportResult {
  readonly row: number;
  readonly ok: boolean;
  readonly record?: EntityRecord;
  readonly errors: readonly string[];
}

/** Registers, classifies, locates and imports configurable assets. */
export class AssetsModule {
  constructor(private readonly records: RecordService) {}

  create(ctx: TenantContext, projectId: string, input: NewAsset): Promise<EntityRecord> {
    return this.records.create(ctx, { ...input, entityClass: ENTITY_CLASS, projectId });
  }

  list(ctx: TenantContext, projectId: string): Promise<EntityRecord[]> {
    return this.records.list(ctx, projectId, ENTITY_CLASS);
  }

  /** Relate an asset to another record (e.g. where it is), with a configured relationship type. */
  relate(ctx: TenantContext, assetId: string, relationship: string, targetId: string): Promise<Edge> {
    return this.records.link(ctx, relationship, assetId, targetId);
  }

  /** Resolve source text to a concrete asset type key. */
  async resolveType(ctx: TenantContext, text: string): Promise<string | undefined> {
    const config = await this.records.tenantConfig(ctx);
    for (const pack of config.packs) {
      const t = pack.resolveEntityType(ENTITY_CLASS, text);
      if (t) return t.key;
    }
    return undefined;
  }

  /**
   * Import rows. Each row is validated for shape only (ADR 0004), so partial
   * data can be stored and completed later. Rows fail independently; with
   * dryRun nothing is written.
   */
  async import(ctx: TenantContext, projectId: string, rows: readonly AssetImportRow[], options: { dryRun?: boolean } = {}): Promise<AssetImportResult[]> {
    const out: AssetImportResult[] = [];
    for (const [i, row] of rows.entries()) {
      const errors: string[] = [];
      const type = await this.resolveType(ctx, row.type);
      if (!type) errors.push(`Unknown asset type "${row.type}"`);
      const targets: { relationship: string; id: string }[] = [];
      for (const r of row.relate ?? []) {
        const target = await this.records.store.findByReference(ctx, projectId, r.entityClass, r.reference);
        if (!target) errors.push(`No ${r.entityClass} with reference "${r.reference}"`);
        else targets.push({ relationship: r.relationship, id: target.id });
      }
      if (errors.length || !type || options.dryRun) {
        out.push({ row: i + 1, ok: errors.length === 0, errors });
        continue;
      }
      try {
        const record = await this.create(ctx, projectId, {
          type,
          ...(row.reference ? { reference: row.reference } : {}),
          ...(row.name ? { name: row.name } : {}),
          ...(row.attributes ? { attributes: row.attributes } : {}),
          ...(row.classifications ? { classifications: row.classifications } : {}),
          ...(row.naming ? { naming: row.naming } : {}),
        });
        for (const t of targets) await this.records.link(ctx, t.relationship, record.id, t.id);
        out.push({ row: i + 1, ok: true, record, errors: [] });
      } catch (e) {
        if (!(e instanceof RecordError)) throw e;
        out.push({ row: i + 1, ok: false, errors: e.details.length ? [...e.details] : [e.message] });
      }
    }
    return out;
  }
}
