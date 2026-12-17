import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { MAX_UPLOAD_BYTES } from "@vms/contracts";
import { GridFSBucket, type ObjectId } from "mongodb";
import { type DataMode, requestContext } from "../core/context";
import { env } from "../core/env";
import { AppError, Errors } from "../core/errors";
import { database, sys } from "../core/mongo";

// Port of apps/api/src/infra/storage/storage.service.ts. S3 is replaced by MongoDB GridFS
// (bucket "files", in the database of the request's data mode). Presigned S3 URLs become
// short-lived HMAC-signed URLs served by this app:
//   PUT /api/v1/files/blob/:token   (upload; Content-Type must match the signed type)
//   GET /api/v1/files/blob/:token   (download as an attachment)
// The GridFS filename is the storage key; a new upload to the same key replaces the old object.

export const UPLOAD_URL_TTL_SECONDS = 10 * 60;
export const DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

const BUCKET = "files";
const BLOB_PATH = "/api/v1/files/blob/";

interface UrlClaims {
  /** put = upload, get = download */
  o: "put" | "get";
  /** storage key */
  k: string;
  /** content type the upload must declare (put) */
  t?: string;
  /** download file name (get) */
  n?: string;
  /** SHA-256 recorded when the upload was verified (get): the served bytes must still match */
  h?: string;
  /** data mode = database the object lives in */
  m: DataMode;
  /** expiry, epoch seconds */
  e: number;
}

function signingKey(): Buffer {
  // Derived from the data-encryption key so no extra secret has to be configured.
  return createHmac("sha256", env().DATA_ENCRYPTION_KEY).update("vms-storage-url-v1").digest();
}

function sign(claims: UrlClaims): string {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const mac = createHmac("sha256", signingKey()).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

function verify(token: string, op: UrlClaims["o"]): UrlClaims {
  const invalid = Errors.forbidden("The link is invalid or has expired.");
  const [payload, mac, extra] = token.split(".");
  if (!payload || !mac || extra !== undefined) throw invalid;
  const expected = createHmac("sha256", signingKey()).update(payload).digest();
  let given: Buffer;
  try {
    given = Buffer.from(mac, "base64url");
  } catch {
    throw invalid;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid;
  let claims: UrlClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as UrlClaims;
  } catch {
    throw invalid;
  }
  if (claims.o !== op || typeof claims.k !== "string" || typeof claims.e !== "number" || claims.e * 1000 <= Date.now()) throw invalid;
  if (claims.m !== "live" && claims.m !== "demo") throw invalid;
  return claims;
}

function currentMode(): DataMode {
  return requestContext.get()?.dataMode ?? "live";
}

/** Object storage on GridFS. Objects are private; access is only through short-lived signed URLs. */
export class StorageService {
  readonly bucket = BUCKET;

  private async gridfs(mode?: DataMode): Promise<GridFSBucket> {
    return new GridFSBucket(await database(mode ?? currentMode()), { bucketName: BUCKET });
  }

  async presignUpload(key: string, contentType: string): Promise<string> {
    const token = sign({ o: "put", k: key, t: contentType, m: currentMode(), e: Math.floor(Date.now() / 1000) + UPLOAD_URL_TTL_SECONDS });
    return `${BLOB_PATH}${token}`;
  }

  async presignDownload(key: string, fileName: string, sha256: string | null = null): Promise<string> {
    const token = sign({ o: "get", k: key, n: fileName, ...(sha256 ? { h: sha256 } : {}), m: currentMode(), e: Math.floor(Date.now() / 1000) + DOWNLOAD_URL_TTL_SECONDS });
    return `${BLOB_PATH}${token}`;
  }

  /** SHA-256 (hex) of the stored object, or null if it does not exist. */
  async sha256(key: string): Promise<string | null> {
    const bucket = await this.gridfs();
    const file = (await bucket.find({ filename: key }).sort({ uploadDate: -1, _id: -1 }).limit(1).toArray())[0];
    if (!file) return null;
    const hash = createHash("sha256");
    for await (const chunk of bucket.openDownloadStream(file._id)) hash.update(chunk as Buffer);
    return hash.digest("hex");
  }

  /** Size and content type of a stored object, or null if it does not exist. */
  async head(key: string): Promise<{ sizeBytes: number; contentType: string | null } | null> {
    const bucket = await this.gridfs();
    const file = (await bucket.find({ filename: key }).sort({ uploadDate: -1, _id: -1 }).limit(1).toArray())[0];
    if (!file) return null;
    return { sizeBytes: Number(file.length ?? 0), contentType: (file.metadata?.contentType as string | undefined) ?? null };
  }

  async delete(key: string): Promise<void> {
    const bucket = await this.gridfs();
    const files = await bucket.find({ filename: key }).toArray();
    for (const f of files) await bucket.delete(f._id).catch(() => undefined);
  }

  /** Server-side upload (used by tests and internal jobs). */
  async put(key: string, body: Buffer, contentType: string, mode?: DataMode): Promise<void> {
    const bucket = await this.gridfs(mode);
    const id = await new Promise<ObjectId>((resolve, reject) => {
      const stream = bucket.openUploadStream(key, { metadata: { contentType } });
      stream.once("finish", () => resolve(stream.id));
      stream.once("error", reject);
      stream.end(body);
    });
    // Same key = overwrite (S3 semantics): drop older revisions.
    const older = await bucket.find({ filename: key, _id: { $ne: id } }).toArray();
    for (const f of older) await bucket.delete(f._id).catch(() => undefined);
  }

  /** PUT /files/blob/:token — the browser uploads the file body to the signed URL. */
  async handleUpload(token: string, request: Request): Promise<Response> {
    const claims = verify(token, "put");
    const declared = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    // The S3 signature covered the Content-Type: any other type is refused the same way.
    if (declared !== claims.t) throw Errors.forbidden("The upload does not match the signed content type.");
    // Only a pending upload accepts bytes: once the file was checked and accepted, its content
    // cannot be replaced through a still-valid upload link.
    const row = await sys("files").findOne({ storageKey: claims.k }, { projection: { status: 1 } });
    if (row?.status !== "pending") throw Errors.conflict("This upload is already finished. Start a new upload.");
    const length = Number(request.headers.get("content-length") ?? "0");
    if (length > MAX_UPLOAD_BYTES) throw tooLarge();

    const chunks: Buffer[] = [];
    let total = 0;
    if (request.body) {
      const reader = request.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_UPLOAD_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw tooLarge();
        }
        chunks.push(Buffer.from(value));
      }
    }
    await this.put(claims.k, Buffer.concat(chunks, total), claims.t!, claims.m);
    return new Response(null, { status: 200 });
  }

  /** GET /files/blob/:token — stream the object as an attachment. */
  async handleDownload(token: string): Promise<Response> {
    const claims = verify(token, "get");
    const bucket = await this.gridfs(claims.m);
    const file = (await bucket.find({ filename: claims.k }).sort({ uploadDate: -1, _id: -1 }).limit(1).toArray())[0];
    if (!file) throw Errors.notFound("File");
    const safeName = (claims.n ?? "file").replace(/["\\\r\n]/g, "_");
    let body: ReadableStream<Uint8Array>;
    if (claims.h) {
      // Files are at most a few MB: read, check against the hash taken at verification, then serve.
      const chunks: Buffer[] = [];
      for await (const chunk of bucket.openDownloadStream(file._id)) chunks.push(chunk as Buffer);
      const bytes = Buffer.concat(chunks);
      if (createHash("sha256").update(bytes).digest("hex") !== claims.h) throw Errors.conflict("The stored file no longer matches the file that was checked. Upload it again.");
      body = new Blob([bytes]).stream();
    } else {
      body = Readable.toWeb(bucket.openDownloadStream(file._id)) as unknown as ReadableStream<Uint8Array>;
    }
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": (file.metadata?.contentType as string | undefined) ?? "application/octet-stream",
        "content-length": String(file.length),
        "content-disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(claims.n ?? "file")}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        // User uploads are served from the app's own origin: never let them run as a document.
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  }
}

function tooLarge(): AppError {
  return new AppError(413, "payload_too_large", "Payload too large", "Files must be 4 MB or smaller.");
}

export const storageService = new StorageService();
