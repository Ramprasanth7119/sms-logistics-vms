import { describe, expect, it } from "vitest";
import { bestRate, placeScore } from "./lane-match";

const rate = (origin: string, destination: string, effectiveFrom = "2026-06-01", customerId: string | null = null) => ({ origin, destination, effectiveFrom, customerId });

describe("lane matching", () => {
  it("matches a short plant code inside a longer place name", () => {
    expect(placeScore("TCR", "PERAMBALUR TCR")).toBe(1);
    expect(placeScore("TCR", "MRF TCR")).toBe(1);
    expect(placeScore("Salem FDC", "SALEM FDC")).toBe(2);
    expect(placeScore("TCR", "TVT")).toBe(0);
    expect(placeScore("SALEM FDC", "SALEM")).toBe(0);
  });

  it("prefers the most specific lane, then the customer's own rate, then the newest", () => {
    const rates = [rate("TCR", "SALEM"), rate("PERAMBALUR TCR", "SALEM FDC"), rate("TCR", "SALEM FDC", "2026-09-01"), rate("TCR", "SALEM FDC", "2026-10-01", "mrf")];
    expect(bestRate(rates, { origin: "PERAMBALUR TCR", destination: "SALEM FDC", on: "2026-10-05" })).toBe(rates[1]);
    expect(bestRate(rates, { origin: "MRF TCR", destination: "SALEM FDC", customerId: "mrf", on: "2026-10-05" })).toBe(rates[3]);
    expect(bestRate(rates, { origin: "MRF TCR", destination: "SALEM FDC", customerId: "other", on: "2026-10-05" })).toBe(rates[2]);
  });

  it("ignores rates that start after the trip and lanes that do not match", () => {
    const rates = [rate("TCR", "SALEM FDC", "2026-11-01")];
    expect(bestRate(rates, { origin: "TCR", destination: "SALEM FDC", on: "2026-10-05" })).toBeNull();
    expect(bestRate([rate("AKM", "CHENNAI")], { origin: "TCR", destination: "CHENNAI", on: "2026-10-05" })).toBeNull();
  });
});
