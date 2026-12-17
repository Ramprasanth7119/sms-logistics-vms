import { inflateRawSync } from "node:zlib";
import { Errors } from "../core/errors";

/** Real client workbooks are 50–200 KB and unpack to a few MB with a few dozen parts. */
export const ZIP_LIMITS = { maxEntries: 500, maxUnpackedBytes: 50 * 1024 * 1024 } as const;

export class UnsafeZipError extends Error {}

/**
 * Checks an .xlsx (a zip) before ExcelJS unpacks it, so a small upload cannot expand into gigabytes.
 * Reads the zip's directory, then inflates every part with a hard output cap: a file whose directory
 * understates its sizes is caught by the cap, not trusted. Throws UnsafeZipError.
 */
export function assertSafeZip(buf: Buffer, limits: { maxEntries: number; maxUnpackedBytes: number } = ZIP_LIMITS): void {
  // End-of-central-directory record: within the last 65,557 bytes (22 + longest comment).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new UnsafeZipError("not a zip file");
  const entries = buf.readUInt16LE(eocd + 10);
  const dirOffset = buf.readUInt32LE(eocd + 16);
  // ZIP64 markers: a workbook never needs them.
  if (entries === 0xffff || dirOffset === 0xffffffff) throw new UnsafeZipError("zip64 archive");
  if (entries > limits.maxEntries) throw new UnsafeZipError(`${entries} parts`);

  let unpacked = 0;
  let p = dirOffset;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new UnsafeZipError("damaged directory");
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const declared = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    p += 46 + nameLen + extraLen + commentLen;
    if (compressed === 0xffffffff || declared === 0xffffffff) throw new UnsafeZipError("zip64 entry");
    unpacked += declared;
    if (unpacked > limits.maxUnpackedBytes) throw new UnsafeZipError("declared size over the limit");

    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new UnsafeZipError("damaged entry");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + compressed);
    if (data.length !== compressed) throw new UnsafeZipError("truncated entry");
    if (method === 0) continue; // stored: its size is its length, already counted
    if (method !== 8) throw new UnsafeZipError(`compression method ${method}`);
    try {
      // The cap is what is left of the whole budget, not the entry's own claim.
      const out = inflateRawSync(data, { maxOutputLength: Math.max(1, limits.maxUnpackedBytes - (unpacked - declared)) });
      unpacked += out.length - declared;
    } catch (err) {
      if (err instanceof RangeError || (err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new UnsafeZipError("unpacked size over the limit");
      throw new UnsafeZipError("damaged entry");
    }
    if (unpacked > limits.maxUnpackedBytes) throw new UnsafeZipError("unpacked size over the limit");
  }
}

/** assertSafeZip for an uploaded workbook: refuses it with 422 and a message the user can act on. */
export function assertSafeWorkbook(buf: Buffer): void {
  try {
    assertSafeZip(buf);
  } catch (err) {
    if (!(err instanceof UnsafeZipError)) throw err;
    throw Errors.validation([{ path: "contentBase64", message: "This file is not a normal Excel workbook (it unpacks to far more than its size). Open it in Excel, save it again as .xlsx and retry." }]);
  }
}
