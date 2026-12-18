import "server-only";
import { type CreateUploadRequest, createUploadRequest, type OwnerFilesQuery, ownerFilesQuery } from "@vms/contracts";
import { route } from "../../core/router";
import { storageService } from "../../infra/storage";
import { filesService } from "./files.service";

// Port of apps/api/src/modules/files/files.controller.ts, plus the blob endpoints that replace S3:
// the signed URLs handed out by createUpload/downloadUrl point at /files/blob/:token.

route<CreateUploadRequest>({
  method: "POST",
  path: "/files/uploads",
  access: { permissions: ["file.upload"] },
  body: createUploadRequest,
  handler: ({ auth, body }) => filesService.createUpload(auth!, body),
});

route({
  method: "POST",
  path: "/files/:id/complete",
  access: { permissions: ["file.upload"] },
  uuidParams: ["id"],
  status: 200,
  handler: ({ auth, params }) => filesService.complete(auth!, params.id!),
});

route<unknown, OwnerFilesQuery>({
  method: "GET",
  path: "/files",
  access: { permissions: ["file.read"] },
  query: ownerFilesQuery,
  handler: ({ auth, query }) => filesService.listForOwner(auth!, query),
});

route({
  method: "GET",
  path: "/files/:id",
  access: { permissions: ["file.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => filesService.get(auth!, params.id!),
});

route({
  method: "GET",
  path: "/files/:id/download-url",
  access: { permissions: ["file.read"] },
  uuidParams: ["id"],
  handler: ({ auth, params }) => filesService.downloadUrl(auth!, params.id!),
});

/** Signed upload (the old S3 presigned PUT). The token carries key, content type, data mode and expiry. */
route({
  method: "PUT",
  path: "/files/blob/:token",
  access: "public",
  rawBody: true,
  skipThrottle: true,
  handler: ({ params, request }) => storageService.handleUpload(params.token!, request),
});

/** Signed download (the old S3 presigned GET). */
route({
  method: "GET",
  path: "/files/blob/:token",
  access: "public",
  skipThrottle: true,
  handler: ({ params }) => storageService.handleDownload(params.token!),
});
