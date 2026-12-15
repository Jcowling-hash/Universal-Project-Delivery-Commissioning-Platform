import type { DocumentNodeDef } from "@platform/config-engine";
import type { FileMetadataValue, FileStore, ModuleDescriptor, ProjectId, StoredFile, TenantContext } from "@platform/core";
import { RecordError, type CreateRecordInput, type EntityRecord, type RecordService } from "@platform/records";

export const MODULE_KEY = "documents";
/** Entity class this module manages; configuration binds document types to it. */
export const ENTITY_CLASS = "document";
/**
 * EntityType property naming where a type's files go: a document structure
 * node path such as "library-key/folder-key".
 */
export const LOCATION_PROPERTY = "document-location";

export const descriptor: ModuleDescriptor = {
  key: MODULE_KEY,
  displayName: "Documents",
  version: "0.1.0",
  configSections: ["EntityType", "NamingScheme", "Workflow", "DocumentStructure", "Register"],
};

export type NewDocument = Omit<CreateRecordInput, "entityClass" | "projectId"> & {
  /** Overrides the type's document-location property. */
  readonly location?: string;
};

export interface Revision {
  readonly revision: string;
  readonly fileName: string;
  readonly location: string;
  readonly storageProvider: string;
  readonly externalRef: string;
  readonly url?: string;
  readonly sizeBytes: number;
  readonly checksum: string;
  readonly mediaType?: string;
  readonly at: string;
  readonly by: string;
  readonly note?: string;
}

export interface AddRevisionInput {
  /** Revision label; defaults to the next number. Must be unique per document. */
  readonly revision?: string;
  /** Original file name; its extension is kept. */
  readonly fileName: string;
  readonly content: Uint8Array;
  readonly mediaType?: string;
  readonly note?: string;
}

const FILE_UNSAFE = /["*:<>?/\\|#%~&{}]+/g;

/** Metadata keys a container accepts: every metadata attribute in the container's tree. */
export function containerMetadataKeys(nodes: readonly DocumentNodeDef[], location: string): Set<string> {
  const [containerKey] = location.split("/");
  const container = nodes.find((n) => n.key === containerKey);
  const keys = new Set<string>();
  const walk = (n: DocumentNodeDef) => {
    for (const m of n.metadata ?? []) keys.add(m.key);
    (n.children ?? []).forEach(walk);
  };
  if (container) walk(container);
  return keys;
}

/** Checks a node path exists in a structure. */
export function hasNode(nodes: readonly DocumentNodeDef[], location: string): boolean {
  let level: readonly DocumentNodeDef[] | undefined = nodes;
  for (const key of location.split("/")) {
    const node: DocumentNodeDef | undefined = level?.find((n) => n.key === key);
    if (!node) return false;
    level = node.children;
  }
  return true;
}

/**
 * Document records live in the platform database (register, metadata,
 * revisions, workflow); their files live in the FileStore at the location the
 * configuration names. Revisions are never overwritten.
 */
export class DocumentsModule {
  constructor(
    private readonly records: RecordService,
    private readonly files: FileStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(ctx: TenantContext, projectId: string, input: NewDocument): Promise<EntityRecord> {
    const { location, ...rest } = input;
    const resolved = location ?? (await this.configuredLocation(ctx, input.type));
    if (resolved) await this.checkLocation(ctx, projectId, resolved);
    return this.records.create(ctx, {
      ...rest,
      entityClass: ENTITY_CLASS,
      projectId,
      facts: { ...(rest.facts ?? {}), ...(resolved ? { location: resolved } : {}), revisions: [] },
    });
  }

  list(ctx: TenantContext, projectId: string): Promise<EntityRecord[]> {
    return this.records.list(ctx, projectId, ENTITY_CLASS);
  }

  revisions(record: EntityRecord): Revision[] {
    return [...((record.facts.revisions as Revision[] | undefined) ?? [])];
  }

  current(record: EntityRecord): Revision | undefined {
    return this.revisions(record).at(-1);
  }

  private async configuredLocation(ctx: TenantContext, type: string): Promise<string | undefined> {
    const { pack } = await this.records.typeOf(ctx, type);
    for (const t of pack.lineage(type)) {
      const v = t.properties?.[LOCATION_PROPERTY];
      if (typeof v === "string") return v;
    }
    return undefined;
  }

  private async structureNodes(ctx: TenantContext, projectId: string): Promise<readonly DocumentNodeDef[] | undefined> {
    const project = await this.records.get(ctx, projectId);
    const { pack } = await this.records.typeOf(ctx, project.type);
    const key = pack.inherited(project.type, "documentStructure");
    if (!key) return undefined;
    return (await this.records.tenantConfig(ctx)).get("DocumentStructure", key).nodes;
  }

  private async checkLocation(ctx: TenantContext, projectId: string, location: string): Promise<void> {
    const nodes = await this.structureNodes(ctx, projectId);
    if (!nodes) throw new RecordError("invalid", "The project type has no document structure");
    if (!hasNode(nodes, location)) throw new RecordError("invalid", `"${location}" is not in the project's document structure`);
  }

  /** Store a new revision's file and append it to the document. */
  async addRevision(ctx: TenantContext, documentId: string, input: AddRevisionInput): Promise<{ record: EntityRecord; revision: Revision }> {
    const doc = await this.records.get(ctx, documentId);
    if (doc.entityClass !== ENTITY_CLASS || !doc.projectId) throw new RecordError("invalid", `${doc.reference} is not a project document`);
    const location = doc.facts.location as string | undefined;
    if (!location) throw new RecordError("invalid", `${doc.reference} has no storage location`);
    const existing = this.revisions(doc);
    const label = (input.revision ?? String(existing.length + 1)).trim();
    if (!label) throw new RecordError("invalid", "Revision label is empty");
    if (existing.some((r) => r.revision.toLowerCase() === label.toLowerCase())) {
      throw new RecordError("conflict", `${doc.reference} already has revision ${label}`);
    }
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(input.fileName)?.[0] ?? "";
    const fileName = `${doc.reference} rev ${label}${ext}`.replace(FILE_UNSAFE, "-");

    const accepted = containerMetadataKeys((await this.structureNodes(ctx, doc.projectId)) ?? [], location);
    const metadata: Record<string, FileMetadataValue> = {};
    for (const [k, v] of Object.entries(doc.attributes)) {
      if (!accepted.has(k)) continue;
      if (v === null || ["string", "number", "boolean"].includes(typeof v)) metadata[k] = v as FileMetadataValue;
      else if (typeof v === "object" && v && "value" in v) metadata[k] = (v as { value: number }).value;
      else metadata[k] = JSON.stringify(v);
    }
    if (accepted.has("revision")) metadata.revision = label;

    const stored: StoredFile = await this.files.put(ctx, {
      projectId: doc.projectId as ProjectId,
      location,
      fileName,
      content: input.content,
      metadata,
      ...(input.mediaType ? { mediaType: input.mediaType } : {}),
    });
    const revision: Revision = {
      revision: label,
      fileName: stored.fileName,
      location,
      storageProvider: stored.storageProvider,
      externalRef: stored.externalRef,
      sizeBytes: stored.sizeBytes,
      checksum: stored.checksum,
      at: this.now().toISOString(),
      by: ctx.actorId,
      ...(stored.url ? { url: stored.url } : {}),
      ...(stored.mediaType ? { mediaType: stored.mediaType } : {}),
      ...(input.note ? { note: input.note } : {}),
    };
    const record = await this.records.setFacts(ctx, documentId, { revisions: [...existing, revision], current_revision: label });
    return { record, revision };
  }
}
