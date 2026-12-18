import { z } from "zod";
import { isoDateTime, uuid } from "./common";

/** Uploads pass through the app, and hosted functions accept request bodies up to 4.5 MB. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

export const ALLOWED_UPLOAD_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "application/pdf",
] as const;

/** Entity types a file can be attached to. Extended as modules are added. */
export const FILE_OWNER_TYPES = ["tenant", "vendor", "vehicle", "driver", "trip", "expense", "user"] as const;

export const createUploadRequest = z.object({
  ownerType: z.enum(FILE_OWNER_TYPES),
  ownerId: uuid,
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
    .regex(/^[^\\/:*?"<>|\u0000-\u001f]+$/, "File name contains invalid characters"),
  contentType: z.enum(ALLOWED_UPLOAD_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
});
export type CreateUploadRequest = z.infer<typeof createUploadRequest>;

export const createUploadResponse = z.object({
  fileId: uuid,
  uploadUrl: z.string(),
  method: z.literal("PUT"),
  headers: z.record(z.string(), z.string()),
  expiresAt: isoDateTime,
});
export type CreateUploadResponse = z.infer<typeof createUploadResponse>;

export const fileItem = z.object({
  id: uuid,
  ownerType: z.enum(FILE_OWNER_TYPES),
  ownerId: uuid,
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  status: z.enum(["pending", "uploaded", "rejected"]),
  createdAt: isoDateTime,
});
export type FileItem = z.infer<typeof fileItem>;

export const downloadUrlResponse = z.object({ url: z.string(), expiresAt: isoDateTime });
export type DownloadUrlResponse = z.infer<typeof downloadUrlResponse>;

/** Files of one owner (the LR copies of a trip), newest first: the first is the current one, the rest are the history. */
export const ownerFilesQuery = z.object({ ownerType: z.enum(["trip"]), ownerId: uuid });
export type OwnerFilesQuery = z.infer<typeof ownerFilesQuery>;

export const ownerFileItem = fileItem.extend({
  uploadedById: uuid.nullable(),
  uploadedByName: z.string().nullable(),
  /** The newest uploaded file of the owner; earlier ones are kept as proof. */
  current: z.boolean(),
});
export type OwnerFileItem = z.infer<typeof ownerFileItem>;
