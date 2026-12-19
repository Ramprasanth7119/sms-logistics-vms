import "server-only";
import type { CreateUploadRequest, CreateUploadResponse, DownloadUrlResponse, FileItem, OwnerFileItem, OwnerFilesQuery } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Document } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { col, tx } from "../../core/mongo";
import { DOWNLOAD_URL_TTL_SECONDS, storageService, UPLOAD_URL_TTL_SECONDS } from "../../infra/storage";
import { myDriverIds, myVehicleIds } from "../auth/self-scope";

// Port of apps/api/src/modules/files/files.service.ts (S3 presigned URLs → GridFS + HMAC-signed URLs).

/** Owner types whose entities exist in this phase. Others are enabled as their modules ship. */
const SUPPORTED_OWNERS = new Set(["tenant", "vendor", "user", "vehicle", "driver", "trip"]);

/**
 * Direct uploads: the API issues a short-lived signed PUT URL, the client uploads,
 * then calls `complete` so the API can verify size and type before the file becomes usable.
 */
export class FilesService {
  async createUpload(actor: AuthContext, input: CreateUploadRequest): Promise<CreateUploadResponse> {
    if (!SUPPORTED_OWNERS.has(input.ownerType)) {
      throw Errors.validation([{ path: "ownerType", message: `Attachments for ${input.ownerType} are not available yet` }]);
    }
    // A Trip Desk attaches files to trips only.
    if (actor.scope === "desk" && input.ownerType !== "trip") throw Errors.notFound("Owner");
    const tenantId = actor.tenantId!;
    const id = uuidv7();
    const storageKey = `tenant/${tenantId}/${input.ownerType}/${input.ownerId}/${id}/${sanitizeFileName(input.fileName)}`;

    await tx(async () => {
      const vendorId = await this.resolveOwner(actor, input.ownerType, input.ownerId);
      await col("files").insertOne({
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
        createdByName: actor.userName,
        updatedBy: actor.userId,
      });
    });

    return {
      fileId: id,
      uploadUrl: await storageService.presignUpload(storageKey, input.contentType),
      method: "PUT",
      headers: { "Content-Type": input.contentType },
      expiresAt: new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }

  /** Verify the uploaded object matches what was declared; reject (and delete) it otherwise. */
  async complete(actor: AuthContext, fileId: string): Promise<FileItem> {
    const file = await this.find(actor, fileId);
    if (file.status === "uploaded") return toItem(file);
    if (file.status === "rejected") throw Errors.conflict("This upload was rejected. Upload the file again.");

    const stored = await storageService.head(file.storageKey);
    if (!stored) throw Errors.conflict("The file has not been uploaded yet.");
    const matches = stored.sizeBytes === file.sizeBytes && (stored.contentType ?? "").split(";")[0] === file.contentType;
    if (!matches) await storageService.delete(file.storageKey);

    const status = matches ? "uploaded" : "rejected";
    const sha256 = matches ? await storageService.sha256(file.storageKey) : null;
    const updated = await tx(async () => {
      const row = await col("files").findOneAndUpdate({ _id: fileId, status: "pending" }, { $set: { status, sha256, updatedBy: actor.userId, version: file.version + 1 } });
      // Completed by a parallel call in the meantime: its result stands.
      if (!row) return null;
      await auditService.record({
        action: matches ? "file.uploaded" : "file.rejected",
        entityType: "file",
        entityId: fileId,
        after: { ownerType: row.ownerType, ownerId: row.ownerId, fileName: row.fileName, sizeBytes: row.sizeBytes },
      });
      // The LR copy is proof on the trip: its own audit row, found from the trip.
      if (matches && row.ownerType === "trip") {
        await auditService.record({ action: "trip.lr_copy_uploaded", entityType: "trip", entityId: String(row.ownerId), after: { fileId, fileName: row.fileName, sizeBytes: row.sizeBytes } });
      }
      if (matches) {
        await eventsService.emit({
          type: "file.uploaded",
          aggregateType: "file",
          aggregateId: fileId,
          vendorId: row.vendorId,
          payload: { fileId, ownerType: row.ownerType, ownerId: row.ownerId, contentType: row.contentType },
        });
      }
      return row;
    });
    if (!updated) return toItem(await this.find(actor, fileId));
    if (!matches) throw Errors.unsupportedMediaType("The uploaded file does not match the declared size or type.");
    return toItem(updated);
  }

  /** Uploaded files of one trip, newest first. Nothing is ever replaced: an older LR copy stays as history. */
  async listForOwner(actor: AuthContext, q: OwnerFilesQuery): Promise<OwnerFileItem[]> {
    if (actor.scope === "self") throw Errors.notFound("Owner");
    const trip = await col("trips").findOne({ _id: q.ownerId, deletedAt: null }, { projection: { _id: 1 } });
    if (!trip) throw Errors.notFound("Owner");
    const rows = await col("files").find({ ownerType: q.ownerType, ownerId: q.ownerId, status: "uploaded", deletedAt: null }, { sort: { createdAt: -1, _id: -1 } }).toArray();
    return rows.map((r, i) => ({ ...toItem(r), uploadedById: (r.createdBy as string | null) ?? null, uploadedByName: (r.createdByName as string | null | undefined) ?? null, current: i === 0 }));
  }

  /** Which of these owners have at least one uploaded file (the trips list marks the LR copy). */
  async ownersWithFiles(ownerType: "trip", ownerIds: string[]): Promise<Set<string>> {
    if (!ownerIds.length) return new Set();
    const ids = await col("files").distinct("ownerId", { ownerType, ownerId: { $in: ownerIds }, status: "uploaded", deletedAt: null });
    return new Set(ids.map(String));
  }

  async get(actor: AuthContext, fileId: string): Promise<FileItem> {
    return toItem(await this.find(actor, fileId));
  }

  async downloadUrl(actor: AuthContext, fileId: string): Promise<DownloadUrlResponse> {
    const file = await this.find(actor, fileId);
    if (file.status !== "uploaded") throw Errors.notFound("File");
    return {
      url: await storageService.presignDownload(file.storageKey, file.fileName, (file.sha256 as string | null | undefined) ?? null),
      expiresAt: new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }

  private async find(actor: AuthContext, fileId: string): Promise<Document> {
    const row = await col("files").findOne({ _id: fileId, deletedAt: null });
    if (!row || (actor.scope === "self" && !(await this.ownedBySelf(actor, row)))) throw Errors.notFound("File");
    return row;
  }

  /**
   * A driver sees a file they uploaded, or one owned by their own user or driver record or by a
   * vehicle they drive (the documents they can already list). Files with no owner are never theirs.
   */
  private async ownedBySelf(actor: AuthContext, row: Document): Promise<boolean> {
    if (row.createdBy === actor.userId) return true;
    if (!row.ownerType || !row.ownerId) return false;
    if (row.ownerType === "user") return row.ownerId === actor.userId;
    const drivers = await myDriverIds(actor);
    if (row.ownerType === "driver") return drivers.includes(String(row.ownerId));
    if (row.ownerType === "vehicle") return (await myVehicleIds(actor, drivers)).includes(String(row.ownerId));
    return false;
  }

  /** Checks the owner exists and is visible to the caller; returns the vendor that scopes the file. */
  private async resolveOwner(actor: AuthContext, ownerType: string, ownerId: string): Promise<string | null> {
    switch (ownerType) {
      case "tenant":
        if (ownerId !== actor.tenantId || actor.scope !== "tenant") throw Errors.notFound("Owner");
        return null;
      case "user":
        if (ownerId !== actor.userId) throw Errors.forbidden("You can only attach files to your own profile.");
        return actor.scope === "tenant" ? null : (actor.vendorIds[0] ?? null);
      case "vehicle": {
        // A driver attaches only to a vehicle they drive (fuel receipts).
        if (actor.scope === "self" && !(await myVehicleIds(actor)).includes(ownerId)) throw Errors.notFound("Owner");
        const v = await col("vehicles").findOne({ _id: ownerId, deletedAt: null }, { projection: { vendorId: 1 } });
        if (!v) throw Errors.notFound("Owner");
        return v.vendorId;
      }
      case "driver": {
        if (actor.scope === "self" && !(await myDriverIds(actor)).includes(ownerId)) throw Errors.notFound("Owner");
        const d = await col("drivers").findOne({ _id: ownerId, deletedAt: null }, { projection: { vendorId: 1 } });
        if (!d) throw Errors.notFound("Owner");
        return d.vendorId;
      }
      case "trip": {
        // The LR copy is proof for the trip: only someone who may edit trips attaches it, to a trip they can see.
        if (actor.scope === "self" || !actor.permissions.has("trip.update")) throw Errors.forbidden("You cannot attach files to trips.");
        const t = await col("trips").findOne({ _id: ownerId, deletedAt: null }, { projection: { vendorId: 1 } });
        if (!t) throw Errors.notFound("Owner");
        return t.vendorId;
      }
      case "vendor": {
        if (actor.scope === "self") throw Errors.notFound("Owner");
        const vendor = await col("vendors").findOne({ _id: ownerId }, { projection: { _id: 1 } });
        if (!vendor) throw Errors.notFound("Owner");
        return String(vendor._id);
      }
      default:
        throw Errors.notFound("Owner");
    }
  }
}

function toItem(f: Document): FileItem {
  return {
    id: String(f._id),
    ownerType: f.ownerType as FileItem["ownerType"],
    ownerId: f.ownerId,
    fileName: f.fileName,
    contentType: f.contentType,
    sizeBytes: f.sizeBytes,
    status: f.status as FileItem["status"],
    createdAt: (f.createdAt as Date).toISOString(),
  };
}

/** Storage-key-safe file name (the original name is kept in the database for downloads). */
export function sanitizeFileName(name: string): string {
  const cleaned = name.normalize("NFKD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").replace(/^[._]+/, "");
  return (cleaned || "file").slice(-120);
}

export const filesService = new FilesService();
