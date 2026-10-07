import { Injectable } from "@nestjs/common";
import type { CreateUploadRequest, CreateUploadResponse, DownloadUrlResponse, FileItem } from "@vms/contracts";
import { drivers, files, type Transaction, vehicles, vendors } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, eq, isNull } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { DatabaseService } from "../../infra/database/database.service";
import { DOWNLOAD_URL_TTL_SECONDS, StorageService, UPLOAD_URL_TTL_SECONDS } from "../../infra/storage/storage.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

/** Owner types whose entities exist in this phase. Others are enabled as their modules ship. */
const SUPPORTED_OWNERS = new Set(["tenant", "vendor", "user", "vehicle", "driver"]);

/**
 * Direct-to-storage uploads: the API issues a short-lived signed PUT URL, the client uploads,
 * then calls `complete` so the API can verify size and type before the file becomes usable.
 */
@Injectable()
export class FilesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  async createUpload(actor: AuthContext, input: CreateUploadRequest): Promise<CreateUploadResponse> {
    if (!SUPPORTED_OWNERS.has(input.ownerType)) {
      throw Errors.validation([{ path: "ownerType", message: `Attachments for ${input.ownerType} are not available yet` }]);
    }
    const tenantId = actor.tenantId!;
    const id = uuidv7();
    const storageKey = `tenant/${tenantId}/${input.ownerType}/${input.ownerId}/${id}/${sanitizeFileName(input.fileName)}`;

    await this.db.tx(async (tx) => {
      const vendorId = await this.resolveOwner(tx, actor, input.ownerType, input.ownerId);
      await tx.insert(files).values({
        id,
        tenantId,
        vendorId,
        ownerType: input.ownerType,
        ownerId: input.ownerId,
        storageKey,
        fileName: input.fileName,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        status: "pending",
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
    });

    return {
      fileId: id,
      uploadUrl: await this.storage.presignUpload(storageKey, input.contentType),
      method: "PUT",
      headers: { "Content-Type": input.contentType },
      expiresAt: new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }

  /** Verify the uploaded object matches what was declared; reject (and delete) it otherwise. */
  async complete(actor: AuthContext, fileId: string): Promise<FileItem> {
    const file = await this.find(fileId);
    if (file.status === "uploaded") return toItem(file);
    if (file.status === "rejected") throw Errors.conflict("This upload was rejected. Upload the file again.");

    const stored = await this.storage.head(file.storageKey);
    if (!stored) throw Errors.conflict("The file has not been uploaded yet.");
    const matches = stored.sizeBytes === file.sizeBytes && (stored.contentType ?? "").split(";")[0] === file.contentType;
    if (!matches) await this.storage.delete(file.storageKey);

    const status = matches ? "uploaded" : "rejected";
    const updated = await this.db.tx(async (tx) => {
      const row = (
        await tx
          .update(files)
          .set({ status, updatedBy: actor.userId, version: file.version + 1 })
          .where(eq(files.id, fileId))
          .returning()
      )[0]!;
      await this.audit.record(tx, {
        action: matches ? "file.uploaded" : "file.rejected",
        entityType: "file",
        entityId: fileId,
        after: { ownerType: row.ownerType, ownerId: row.ownerId, fileName: row.fileName, sizeBytes: row.sizeBytes },
      });
      if (matches) {
        await this.events.emit(tx, {
          type: "file.uploaded",
          aggregateType: "file",
          aggregateId: fileId,
          vendorId: row.vendorId,
          payload: { fileId, ownerType: row.ownerType, ownerId: row.ownerId, contentType: row.contentType },
        });
      }
      return row;
    });
    if (!matches) throw Errors.unsupportedMediaType("The uploaded file does not match the declared size or type.");
    return toItem(updated);
  }

  async get(fileId: string): Promise<FileItem> {
    return toItem(await this.find(fileId));
  }

  async downloadUrl(fileId: string): Promise<DownloadUrlResponse> {
    const file = await this.find(fileId);
    if (file.status !== "uploaded") throw Errors.notFound("File");
    return {
      url: await this.storage.presignDownload(file.storageKey, file.fileName),
      expiresAt: new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }

  private async find(fileId: string) {
    const row = await this.db.tx(
      async (tx) => (await tx.select().from(files).where(and(eq(files.id, fileId), isNull(files.deletedAt))))[0],
    );
    if (!row) throw Errors.notFound("File");
    return row;
  }

  /** Checks the owner exists and is visible to the caller; returns the vendor that scopes the file. */
  private async resolveOwner(tx: Transaction, actor: AuthContext, ownerType: string, ownerId: string): Promise<string | null> {
    switch (ownerType) {
      case "tenant":
        if (ownerId !== actor.tenantId || actor.scope !== "tenant") throw Errors.notFound("Owner");
        return null;
      case "user":
        if (ownerId !== actor.userId) throw Errors.forbidden("You can only attach files to your own profile.");
        return actor.scope === "tenant" ? null : (actor.vendorIds[0] ?? null);
      case "vehicle": {
        const v = (await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(and(eq(vehicles.id, ownerId), isNull(vehicles.deletedAt))))[0];
        if (!v) throw Errors.notFound("Owner");
        return v.vendorId;
      }
      case "driver": {
        const d = (await tx.select({ vendorId: drivers.vendorId }).from(drivers).where(and(eq(drivers.id, ownerId), isNull(drivers.deletedAt))))[0];
        if (!d) throw Errors.notFound("Owner");
        return d.vendorId;
      }
      case "vendor": {
        const vendor = (await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, ownerId)))[0];
        if (!vendor) throw Errors.notFound("Owner");
        return vendor.id;
      }
      default:
        throw Errors.notFound("Owner");
    }
  }
}

function toItem(f: typeof files.$inferSelect): FileItem {
  return {
    id: f.id,
    ownerType: f.ownerType as FileItem["ownerType"],
    ownerId: f.ownerId,
    fileName: f.fileName,
    contentType: f.contentType,
    sizeBytes: f.sizeBytes,
    status: f.status as FileItem["status"],
    createdAt: f.createdAt.toISOString(),
  };
}

/** Storage-key-safe file name (the original name is kept in the database for downloads). */
export function sanitizeFileName(name: string): string {
  const cleaned = name.normalize("NFKD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").replace(/^[._]+/, "");
  return (cleaned || "file").slice(-120);
}
