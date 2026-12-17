import { describe, expect, it } from "vitest";
import { bestRate, placeScore } from "./lane-match";

const rate = (origin: string, destination: string, effectiveFrom = "2026-06-01", customerId: string | null = null, vehicleType: string | null = null) => ({ origin, destination, effectiveFrom, customerId, vehicleType });

describe("lane matching", () => {
  it("matches a short plant code inside a longer place name", () => {
    expect(placeScore("TCR", "PERAMBALUR TCR")).toBe(1);
    expect(placeScore("TCR", "MRF TCR")).toBe(1);
    expect(placeScore("Salem FDC", "SALEM FDC")).toBe(2);
    expect(placeScore("TCR", "TVT")).toBe(0);
    expect(placeScore("SALEM FDC", "SALEM")).toBe(0);
  });

  it("prefers the customer's own rate, then the newest, then the most specific lane", () => {
    const rates = [rate("TCR", "SALEM"), rate("PERAMBALUR TCR", "SALEM FDC"), rate("TCR", "SALEM FDC", "2026-09-01"), rate("TCR", "SALEM FDC", "2026-10-01", "mrf")];
    // The September rate replaces the older June one, although the June one names the place in more words.
    expect(bestRate(rates, { origin: "PERAMBALUR TCR", destination: "SALEM FDC", on: "2026-10-05" })).toBe(rates[2]);
    expect(bestRate(rates, { origin: "PERAMBALUR TCR", destination: "SALEM FDC", on: "2026-08-05" })).toBe(rates[1]);
    expect(bestRate(rates, { origin: "MRF TCR", destination: "SALEM FDC", customerId: "mrf", on: "2026-10-05" })).toBe(rates[3]);
    expect(bestRate(rates, { origin: "MRF TCR", destination: "SALEM FDC", customerId: "other", on: "2026-10-05" })).toBe(rates[2]);
    // Same date: the more specific lane wins.
    const sameDay = [rate("TCR", "SALEM", "2026-09-01"), rate("TCR", "SALEM FDC", "2026-09-01")];
    expect(bestRate(sameDay, { origin: "TCR", destination: "SALEM FDC", on: "2026-10-05" })).toBe(sameDay[1]);
  });

  it("filters by vehicle type only when the trip's type is known", () => {
    const rates = [rate("TCR", "CHENNAI", "2026-06-01", null, null), rate("TCR", "CHENNAI", "2026-06-01", null, "32 FT MXL"), rate("TCR", "CHENNAI", "2026-06-01", null, "20 FT SXL")];
    expect(bestRate(rates, { origin: "TCR", destination: "CHENNAI", vehicleType: "32 ft mxl", on: "2026-10-05" })).toBe(rates[1]);
    expect(bestRate(rates, { origin: "TCR", destination: "CHENNAI", vehicleType: "20FT SXL", on: "2026-10-05" })).toBe(rates[2]);
    expect(bestRate(rates, { origin: "TCR", destination: "CHENNAI", vehicleType: "40 FT", on: "2026-10-05" })).toBe(rates[0]);
    // Unknown type: the untyped rate first.
    expect(bestRate(rates, { origin: "TCR", destination: "CHENNAI", vehicleType: null, on: "2026-10-05" })).toBe(rates[0]);
    // The client's sheet types every lane ("32ft MA") and trucks have no type: the typed rate still applies.
    const sheet = [rate("TCR", "KRISHNAGIRI ISO", "2026-06-01", "mrf", "32ft MA")];
    expect(bestRate(sheet, { origin: "PERAMBALUR TCR", destination: "KRISHNAGIRI ISO", customerId: "mrf", on: "2026-10-05" })).toBe(sheet[0]);
    // A known type never takes another type's rate.
    expect(bestRate(sheet, { origin: "TCR", destination: "KRISHNAGIRI ISO", customerId: "mrf", vehicleType: "20 FT", on: "2026-10-05" })).toBeNull();
  });

  it("ignores rates that start after the trip and lanes that do not match", () => {
    const rates = [rate("TCR", "SALEM FDC", "2026-11-01")];
    expect(bestRate(rates, { origin: "TCR", destination: "SALEM FDC", on: "2026-10-05" })).toBeNull();
    expect(bestRate([rate("AKM", "CHENNAI")], { origin: "TCR", destination: "CHENNAI", on: "2026-10-05" })).toBeNull();
  });
});
