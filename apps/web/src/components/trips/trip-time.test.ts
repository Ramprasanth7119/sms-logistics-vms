import { afterEach, describe, expect, it } from "vitest";
import { fromLocalInput, toLocalInput } from "./trip-time";

describe("trip form times use the company zone, not the laptop's", () => {
  const original = process.env.TZ;
  afterEach(() => {
    process.env.TZ = original;
  });

  it("shows an instant as India's clock on a laptop set to New York", () => {
    process.env.TZ = "America/New_York";
    expect(toLocalInput("2026-10-31T20:00:00.000Z", "Asia/Kolkata")).toBe("2026-11-01T01:30");
    expect(toLocalInput("2026-10-31T20:00:00.000Z", "Asia/Dubai")).toBe("2026-11-01T00:00");
  });

  it("reads a typed time as India's clock on a laptop set to Sydney", () => {
    process.env.TZ = "Australia/Sydney";
    expect(fromLocalInput("2026-11-01T01:30", "Asia/Kolkata")).toBe("2026-10-31T20:00:00.000Z");
  });

  it("round-trips both ways and handles empty values", () => {
    process.env.TZ = "America/Los_Angeles";
    const iso = "2026-12-19T04:45:00.000Z";
    expect(fromLocalInput(toLocalInput(iso, "Asia/Kolkata"), "Asia/Kolkata")).toBe(iso);
    expect(toLocalInput(null, "Asia/Kolkata")).toBe("");
    expect(fromLocalInput("", "Asia/Kolkata")).toBeNull();
  });
});
