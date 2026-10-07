import type { CreateUploadResponse, DownloadUrlResponse, FileItem } from "@vms/contracts";
import { MAX_UPLOAD_BYTES } from "@vms/contracts";
import { api } from "@/lib/api/client";

const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"]);

/** Upload a file straight to storage via a signed URL, then let the API verify it. Returns the file id. */
export async function uploadFile(ownerType: string, ownerId: string, file: File): Promise<FileItem> {
  if (!ALLOWED.has(file.type)) throw new Error("Upload a PDF or an image (JPG, PNG, WebP, HEIC).");
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files must be 20 MB or smaller.");
  const upload = await api<CreateUploadResponse>("/files/uploads", {
    method: "POST",
    body: { ownerType, ownerId, fileName: file.name, contentType: file.type, sizeBytes: file.size },
  });
  const put = await fetch(upload.uploadUrl, { method: "PUT", headers: upload.headers, body: file });
  if (!put.ok) throw new Error("The upload did not complete. Check your connection and try again.");
  return api<FileItem>(`/files/${upload.fileId}/complete`, { method: "POST" });
}

/** Open a stored file in a new tab using a short-lived signed URL. */
export async function openFile(fileId: string): Promise<void> {
  const { url } = await api<DownloadUrlResponse>(`/files/${fileId}/download-url`);
  window.open(url, "_blank", "noopener,noreferrer");
}
