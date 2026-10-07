/**
 * UUIDv7 (RFC 9562): 48-bit Unix-millisecond timestamp + random bits.
 * Time-ordered, so it indexes well, and can be generated on a device while offline.
 */
let lastMs = -1;
let lastSeq = 0;

export function uuidv7(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  // Keep ids monotonic within the same millisecond using a 12-bit counter in rand_a.
  if (now === lastMs) {
    lastSeq = (lastSeq + 1) & 0xfff;
  } else {
    lastMs = now;
    lastSeq = ((bytes[6]! & 0x0f) << 8) | bytes[7]!;
    lastSeq &= 0x7ff; // leave headroom so the counter rarely wraps
  }

  const ms = BigInt(now);
  bytes[0] = Number((ms >> 40n) & 0xffn);
  bytes[1] = Number((ms >> 32n) & 0xffn);
  bytes[2] = Number((ms >> 24n) & 0xffn);
  bytes[3] = Number((ms >> 16n) & 0xffn);
  bytes[4] = Number((ms >> 8n) & 0xffn);
  bytes[5] = Number(ms & 0xffn);
  bytes[6] = 0x70 | ((lastSeq >> 8) & 0x0f); // version 7
  bytes[7] = lastSeq & 0xff;
  bytes[8] = 0x80 | (bytes[8]! & 0x3f); // RFC 4122 variant

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}
