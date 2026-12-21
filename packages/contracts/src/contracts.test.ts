import { describe, expect, it } from "vitest";
import { advanceInput, createUploadRequest, createUserRequest, email, loginRequest, ownerFilesQuery, phoneE164, REPORT_KEYS, settlementInput, tripInput, tripListQuery, updateMembershipRequest } from "./index";

const VENDOR_1 = "01a117c0-076d-750a-9d3e-ae22245577d3";
const VENDOR_2 = "01a117c0-076d-750a-9d3e-ae22245577d4";

describe("common fields", () => {
  it("normalizes email and validates E.164 phones", () => {
    expect(email.parse("  Asha@Example.COM ")).toBe("asha@example.com");
    expect(phoneE164.safeParse("+919876543210").success).toBe(true);
    expect(phoneE164.safeParse("9876543210").success).toBe(false);
  });

  it("requires a password on login", () => {
    expect(loginRequest.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
  });
});

describe("createUserRequest", () => {
  const base = { name: "Asha Raman", email: "asha@example.com", roleKey: "viewer" as const };

  it("needs an email or a phone", () => {
    expect(createUserRequest.safeParse({ name: "X Y", roleKey: "viewer", scopeType: "tenant" }).success).toBe(false);
  });

  it("matches vendors to the scope", () => {
    expect(createUserRequest.safeParse({ ...base, scopeType: "tenant", vendorIds: [] }).success).toBe(true);
    expect(createUserRequest.safeParse({ ...base, scopeType: "vendor", vendorIds: [] }).success).toBe(false);
    expect(createUserRequest.safeParse({ ...base, scopeType: "tenant", vendorIds: [VENDOR_1] }).success).toBe(false);
    expect(
      createUserRequest.safeParse({ ...base, roleKey: "driver", scopeType: "self", vendorIds: [VENDOR_1, VENDOR_2] }).success,
    ).toBe(false);
  });
});

describe("updateMembershipRequest", () => {
  it("requires a version and at least one change", () => {
    expect(updateMembershipRequest.safeParse({ status: "disabled" }).success).toBe(false);
    expect(updateMembershipRequest.safeParse({ version: 3 }).success).toBe(false);
    expect(updateMembershipRequest.safeParse({ version: 3, status: "disabled" }).success).toBe(true);
  });
});

describe("createUploadRequest", () => {
  const ok = { ownerType: "vendor", ownerId: VENDOR_1, fileName: "rc.pdf", contentType: "application/pdf", sizeBytes: 1000 };

  it("accepts allowed uploads and rejects unsafe names, types and sizes", () => {
    expect(createUploadRequest.safeParse(ok).success).toBe(true);
    expect(createUploadRequest.safeParse({ ...ok, fileName: "../rc.pdf" }).success).toBe(false);
    expect(createUploadRequest.safeParse({ ...ok, fileName: "rc\u0000.pdf" }).success).toBe(false);
    expect(createUploadRequest.safeParse({ ...ok, contentType: "text/html" }).success).toBe(false);
    expect(createUploadRequest.safeParse({ ...ok, sizeBytes: 21 * 1024 * 1024 }).success).toBe(false);
  });
});

describe("LR copy, indent type and 3PL contracts", () => {
  const stops = [{ kind: "pickup", name: "Chennai" }, { kind: "drop", name: "Salem" }];
  it("accepts a trip file owner and nothing else for the owner list", () => {
    expect(createUploadRequest.safeParse({ ownerType: "trip", ownerId: VENDOR_1, fileName: "lr.jpg", contentType: "image/jpeg", sizeBytes: 10 }).success).toBe(true);
    expect(ownerFilesQuery.safeParse({ ownerType: "trip", ownerId: VENDOR_1 }).success).toBe(true);
    expect(ownerFilesQuery.safeParse({ ownerType: "vendor", ownerId: VENDOR_1 }).success).toBe(false);
  });
  it("takes actual or additional and a 3PL flag on a trip, and filters on them", () => {
    const base = { vendorId: VENDOR_1, stops };
    expect(tripInput.safeParse({ ...base, indentType: "additional", thirdParty: true }).success).toBe(true);
    expect(tripInput.safeParse(base).success).toBe(true);
    expect(tripInput.safeParse({ ...base, indentType: "extra" }).success).toBe(false);
    expect(tripListQuery.safeParse({ thirdParty: "true", indentType: "actual" }).success).toBe(true);
    expect(tripListQuery.safeParse({ thirdParty: "maybe" }).success).toBe(false);
  });
  it("lists the two counts reports", () => {
    expect(REPORT_KEYS).toEqual(expect.arrayContaining(["indent_counts_weekly", "indent_counts_monthly"]));
  });
});

describe("advance amounts", () => {
  it("takes rupees and paise, and refuses a third decimal", () => {
    const advance = (amount: number) => advanceInput.safeParse({ payeeName: "Clerk", type: "trip", amount }).success;
    const settlement = (amount: number) => settlementInput.safeParse({ kind: "recovery", mode: "cash", amount }).success;
    for (const ok of [1200.55, 0.1, 1, 999999.99]) expect([advance(ok), settlement(ok)], String(ok)).toEqual([true, true]);
    for (const bad of [1200.555, 0.001]) expect([advance(bad), settlement(bad)], String(bad)).toEqual([false, false]);
  });
});
