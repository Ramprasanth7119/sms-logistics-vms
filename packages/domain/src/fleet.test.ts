import { describe, expect, it } from "vitest";
import {
  daysBetween,
  documentExpiryStatus,
  formatRegistration,
  isValidImei,
  normalizeRegistration,
  registrationError,
  todayIn,
  vehicleDisplayStatus,
} from "./fleet";

describe("registration numbers", () => {
  it("normalizes spacing and case", () => {
    expect(normalizeRegistration(" mh 12-ab.1234 ")).toBe("MH12AB1234");
  });

  it.each(["MH12AB1234", "TN09BC4521", "KA01F1234", "DL1C1234", "22BH1234AA"])("accepts Indian %s", (r) => {
    expect(registrationError(r, "IN")).toBeNull();
  });

  it.each([
    ["XX12AB1234", /state code/],
    ["MH12ABCD1234", /Indian format/],
    ["1234", /Indian format/],
  ])("rejects %s", (r, msg) => {
    expect(registrationError(r, "IN")).toMatch(msg);
  });

  it("is permissive outside India", () => {
    expect(registrationError("A12345", "AE")).toBeNull();
    expect(registrationError("A-12", "AE")).not.toBeNull();
  });

  it("formats for display", () => {
    expect(formatRegistration("MH12AB1234")).toBe("MH 12 AB 1234");
    expect(formatRegistration("22BH1234AA")).toBe("22BH1234AA");
  });
});

describe("document expiry", () => {
  const today = "2026-10-08";
  it("classifies by days to expiry", () => {
    expect(documentExpiryStatus(null, today)).toBe("no_expiry");
    expect(documentExpiryStatus("2026-10-07", today)).toBe("expired");
    expect(documentExpiryStatus("2026-10-08", today)).toBe("expiring_soon");
    expect(documentExpiryStatus("2026-11-07", today)).toBe("expiring_soon");
    expect(documentExpiryStatus("2026-11-08", today)).toBe("valid");
  });

  it("counts days across months and years", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2026-03-01", "2026-02-27")).toBe(-2);
  });

  it("computes today in a time zone", () => {
    const utcLate = new Date("2026-10-07T20:00:00Z"); // already 8 Oct in India
    expect(todayIn("Asia/Kolkata", utcLate)).toBe("2026-10-08");
    expect(todayIn("UTC", utcLate)).toBe("2026-10-07");
  });
});

describe("vehicle display status", () => {
  it("prioritises lifecycle, maintenance and telemetry", () => {
    expect(vehicleDisplayStatus({ lifecycle: "inactive", operational: "on_trip" })).toBe("inactive");
    expect(vehicleDisplayStatus({ lifecycle: "active", operational: "maintenance", telemetry: "offline" })).toBe("maintenance");
    expect(vehicleDisplayStatus({ lifecycle: "active", operational: "on_trip", telemetry: "offline" })).toBe("offline");
    expect(vehicleDisplayStatus({ lifecycle: "active", operational: "on_trip", telemetry: "idle" })).toBe("idle");
    expect(vehicleDisplayStatus({ lifecycle: "active", operational: "on_trip" })).toBe("running");
    expect(vehicleDisplayStatus({ lifecycle: "active", operational: "assigned" })).toBe("assigned");
    expect(vehicleDisplayStatus({ lifecycle: "active", operational: "available" })).toBe("available");
  });
});

describe("IMEI", () => {
  it("validates the Luhn check digit", () => {
    expect(isValidImei("490154203237518")).toBe(true);
    expect(isValidImei("490154203237519")).toBe(false);
    expect(isValidImei("49015420323751")).toBe(false);
  });
});
