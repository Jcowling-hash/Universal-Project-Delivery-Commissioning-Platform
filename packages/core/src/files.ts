import { createHash } from "node:crypto";
import type { TenantContext } from "./context.js";
import type { ProjectId } from "./ids.js";

/** Scalar metadata written alongside a stored file (e.g. library columns). */
export type FileMetadataValue = string | number | boolean | null;

export interface PutFileInput {
  readonly projectId: ProjectId;
  /**
   * Where the file goes, as a configured document structure node path, e.g.
   * "library-key/folder-key". The store maps it to its own location.
   */
  readonly location: string;
  readonly fileName: string;
  readonly content: Uint8Array;
  readonly mediaType?: string;
  /** Column values keyed by the attribute key that defined the column. */
  readonly metadata?: Readonly<Record<string, FileMetadataValue>>;
}

/** A file held by an external store. Mirrors core.file_object. */
export interface StoredFile {
  readonly storageProvider: string;
  /** Provider-specific id; stable for the life of the file. */
  readonly externalRef: string;
  readonly url?: string;
  readonly fileName: string;
  readonly mediaType?: string;
  readonly sizeBytes: number;
  /** "sha256:<hex>" of the content as uploaded. */
  readonly checksum: string;
}

/**
 * Port for binary document storage. PostgreSQL keeps the records; files live
 * in a document store (a collaboration platform in production).
 */
export interface FileStore {
  put(ctx: TenantContext, input: PutFileInput): Promise<StoredFile>;
}

export function sha256(content: Uint8Array): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

/** In-memory FileStore for tests and demos. */
export class InMemoryFileStore implements FileStore {
  readonly files = new Map<string, { ctx: TenantContext; input: PutFileInput; stored: StoredFile }>();

  async put(ctx: TenantContext, input: PutFileInput): Promise<StoredFile> {
    const externalRef = `${ctx.tenantId}/${input.projectId}/${input.location}/${input.fileName}`;
    if (this.files.has(externalRef)) throw new Error(`File already exists: ${externalRef}`);
    const stored: StoredFile = {
      storageProvider: "memory",
      externalRef,
      fileName: input.fileName,
      sizeBytes: input.content.byteLength,
      checksum: sha256(input.content),
      ...(input.mediaType ? { mediaType: input.mediaType } : {}),
    };
    this.files.set(externalRef, { ctx, input, stored });
    return stored;
  }
}

/** Routes each call to the store for the context's tenant (each tenant has its own directory and credentials). */
export class TenantFileStore implements FileStore {
  constructor(private readonly storeFor: (ctx: TenantContext) => FileStore | Promise<FileStore>) {}

  async put(ctx: TenantContext, input: PutFileInput): Promise<StoredFile> {
    return (await this.storeFor(ctx)).put(ctx, input);
  }
}
