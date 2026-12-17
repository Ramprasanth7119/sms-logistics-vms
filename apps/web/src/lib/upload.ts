import type { CreateUploadResponse, DownloadUrlResponse, FileItem } from "@vms/contracts";
import { MAX_UPLOAD_BYTES } from "@vms/contracts";
import { api, isNetworkError } from "@/lib/api/client";
import { getSyncEngine, useSyncStatus } from "@/lib/offline/engine";

const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"]);

function assertUploadable(file: File): void {
  if (!ALLOWED.has(file.type)) throw new Error("Upload a PDF or an image (JPG, PNG, WebP, HEIC).");
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files must be 4 MB or smaller. Scan at a lower resolution or compress the PDF.");
}

/** Upload a file straight to storage via a signed URL, then let the API verify it. Returns the file id. */
export async function uploadFile(ownerType: string, ownerId: string, file: File): Promise<FileItem> {
  assertUploadable(file);
  const upload = await api<CreateUploadResponse>("/files/uploads", {
    method: "POST",
    body: { ownerType, ownerId, fileName: file.name, contentType: file.type, sizeBytes: file.size },
  });
  const put = await fetch(upload.uploadUrl, { method: "PUT", headers: upload.headers, body: file });
  if (!put.ok) throw new Error("The upload did not complete. Check your connection and try again.");
  return api<FileItem>(`/files/${upload.fileId}/complete`, { method: "POST" });
}

/**
 * Upload now, or — without a connection — keep the file on the device and upload it before the
 * change that uses it is synced. Returns the id to send as fileId.
 */
export async function uploadOrQueue(ownerType: string, ownerId: string, file: File): Promise<string> {
  assertUploadable(file);
  const engine = getSyncEngine();
  if (!engine || useSyncStatus.getState().online) {
    try {
      return (await uploadFile(ownerType, ownerId, file)).id;
    } catch (err) {
      if (!engine || !isNetworkError(err)) throw err;
    }
  }
  return engine.queueFile(ownerType, ownerId, file);
}

/**
 * Open a stored file in a new tab using a short-lived signed URL. Call it straight from the click:
 * the tab is opened before anything is awaited, because Safari on iPhone blocks a window.open that
 * comes after an await. Where the browser refuses the new tab, the file opens in this tab instead.
 */
export async function openFile(fileId: string): Promise<void> {
  const tab = window.open("", "_blank");
  // The new tab must not be able to reach back into the app.
  if (tab) tab.opener = null;
  const go = (url: string) => {
    if (tab && !tab.closed) tab.location.href = url;
    else window.location.assign(url);
  };
  try {
    // A file chosen offline and not uploaded yet opens from the device.
    const queued = await getSyncEngine()?.db.blobs.get(fileId);
    if (queued) {
      const local = URL.createObjectURL(queued.file);
      go(local);
      setTimeout(() => URL.revokeObjectURL(local), 60_000);
      return;
    }
    const { url } = await api<DownloadUrlResponse>(`/files/${fileId}/download-url`);
    go(url);
  } catch (err) {
    tab?.close();
    throw err;
  }
}
