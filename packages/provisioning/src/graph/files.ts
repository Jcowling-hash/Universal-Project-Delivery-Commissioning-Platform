import { sha256, type FileStore, type PutFileInput, type StoredFile, type TenantContext } from "@platform/core";
import { columnName } from "../from-config.js";
import type { ProvisioningService } from "../service.js";
import { encodePath, type GraphClient } from "./client.js";
import { GRAPH_PROVIDER } from "./workspace.js";

/** Files above this size are sent through an upload session. */
export const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
/** Upload session chunks must be multiples of 320 KiB. */
export const UPLOAD_CHUNK = 320 * 1024 * 12;

interface DriveItem {
  id: string;
  name: string;
  webUrl?: string;
  size?: number;
}

/**
 * FileStore over Microsoft Graph. Locations are configured document structure
 * node paths, resolved through what ProvisioningService recorded. Files are
 * never overwritten: a name clash fails, so revisions get distinct names.
 */
export class GraphFileStore implements FileStore {
  constructor(
    private readonly client: GraphClient,
    private readonly provisioning: ProvisioningService,
  ) {}

  async put(ctx: TenantContext, input: PutFileInput): Promise<StoredFile> {
    const location = await this.provisioning.locate(ctx, input.projectId, input.location);
    if (!location) throw new Error(`Location "${input.location}" is not provisioned for project ${input.projectId}`);
    const driveId = location.details.driveId;
    if (!driveId) throw new Error(`Location "${input.location}" is not in a library`);
    const path = encodePath(location.folderPath ? `${location.folderPath}/${input.fileName}` : input.fileName);
    const item =
      input.content.byteLength <= SIMPLE_UPLOAD_LIMIT
        ? (
            await this.client.request<DriveItem>("PUT", `/drives/${driveId}/root:/${path}:/content?@microsoft.graph.conflictBehavior=fail`, {
              bytes: input.content,
              headers: { "Content-Type": input.mediaType ?? "application/octet-stream" },
            })
          ).body
        : await this.uploadLarge(driveId, path, input.content);
    const fields = Object.fromEntries(
      Object.entries(input.metadata ?? {})
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => [columnName(k), v]),
    );
    if (Object.keys(fields).length > 0) {
      await this.client.request("PATCH", `/drives/${driveId}/items/${item.id}/listItem/fields`, { body: fields });
    }
    return {
      storageProvider: GRAPH_PROVIDER,
      externalRef: `${driveId}:${item.id}`,
      fileName: item.name,
      sizeBytes: input.content.byteLength,
      checksum: sha256(input.content),
      ...(item.webUrl ? { url: item.webUrl } : {}),
      ...(input.mediaType ? { mediaType: input.mediaType } : {}),
    };
  }

  private async uploadLarge(driveId: string, path: string, content: Uint8Array): Promise<DriveItem> {
    const session = await this.client.request<{ uploadUrl: string }>("POST", `/drives/${driveId}/root:/${path}:/createUploadSession`, {
      body: { item: { "@microsoft.graph.conflictBehavior": "fail" } },
    });
    const total = content.byteLength;
    for (let start = 0; start < total; start += UPLOAD_CHUNK) {
      const end = Math.min(start + UPLOAD_CHUNK, total);
      const res = await this.client.request<DriveItem>("PUT", session.body.uploadUrl, {
        absolute: true,
        anonymous: true,
        bytes: content.subarray(start, end),
        headers: { "Content-Range": `bytes ${start}-${end - 1}/${total}` },
      });
      if (end === total) return res.body;
    }
    throw new Error("Upload session ended without a file");
  }
}
