import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { redact } from "../modules/audit/audit.service";
import { deviceLabelFrom } from "../modules/auth/session.service";
import { sanitizeFileName } from "../modules/files/files.service";
import { decryptSecret, encryptSecret, randomDigits, safeEqual } from "./crypto";

describe("secret encryption", () => {
  const key = randomBytes(32);

  it("round-trips and uses a fresh IV each time", () => {
    const a = encryptSecret("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", key);
    const b = encryptSecret("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", key);
    expect(a).not.toBe(b);
    expect(decryptSecret(a, key)).toBe("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP");
  });

  it("detects tampering and wrong keys", () => {
    const sealed = encryptSecret("secret", key);
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."), key)).toThrow();
    expect(() => decryptSecret(sealed, randomBytes(32))).toThrow();
  });
});

describe("helpers", () => {
  it("generates numeric codes of the requested length", () => {
    for (let i = 0; i < 50; i++) expect(randomDigits(6)).toMatch(/^\d{6}$/);
  });

  it("compares strings in constant time", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });

  it("redacts secrets from audit snapshots but keeps business fields", () => {
    expect(
      redact({ code: "MRF", name: "MRF", passwordHash: "x", nested: { refreshToken: "y", items: [{ otp: "1" }] }, at: new Date(0) }),
    ).toEqual({
      code: "MRF",
      name: "MRF",
      passwordHash: "[redacted]",
      nested: { refreshToken: "[redacted]", items: [{ otp: "[redacted]" }] },
      at: "1970-01-01T00:00:00.000Z",
    });
  });

  it("makes storage-safe file names", () => {
    expect(sanitizeFileName("RC copy (front).png")).toBe("RC_copy_front_.png");
    expect(sanitizeFileName("../../etc/passwd")).toBe("etc_passwd");
    expect(sanitizeFileName("...")).toBe("file");
  });

  it("labels devices from the user agent", () => {
    expect(deviceLabelFrom("Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/130.0 Safari/537.36", "web")).toBe("Chrome on Windows");
    expect(deviceLabelFrom(null, "mobile")).toBe("Mobile app");
  });
});
