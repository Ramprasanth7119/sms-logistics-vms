import { describe, expect, it } from "vitest";
import { closeSpelling, placeList, placeMatch, typicalAmount } from "./places";

// Shapes taken from the client's sheets: Indent uses plant codes, Today Booking the full names.
const counts = [
  { name: "TVT", kind: "pickup" as const, n: 10 },
  { name: "AKM", kind: "pickup" as const, n: 6 },
  { name: "ARAKKONAM", kind: "pickup" as const, n: 3 },
  { name: "ARAKONAM", kind: "pickup" as const, n: 1 },
  { name: "PONDICHERRY", kind: "pickup" as const, n: 6 },
  { name: "EXEL RUBBER", kind: "pickup" as const, n: 2 },
  { name: "PERAMBALUR TCR", kind: "pickup" as const, n: 6 },
  { name: "COCHIN PORT", kind: "pickup" as const, n: 2 },
  { name: "SALEM FDC", kind: "drop" as const, n: 9 },
  { name: "TCR", kind: "drop" as const, n: 1 },
];
const billed = [
  ...Array.from({ length: 3 }, () => ({ code: "AKM", pickup: "ARAKKONAM" })),
  { code: "AKM", pickup: "ARAKONAM" },
  ...Array.from({ length: 5 }, () => ({ code: "PDY", pickup: "PONDICHERRY" })),
  { code: "PDY", pickup: "EXEL RUBBER" },
  ...Array.from({ length: 6 }, () => ({ code: "TCR", pickup: "PERAMBALUR TCR" })),
  { code: "TCR", pickup: "COCHIN PORT" },
  { code: "TCR", pickup: "COCHIN PORT" },
  { code: "TVT", pickup: "TVT" },
];

describe("trip places", () => {
  const list = placeList(counts, billed);
  const get = (n: string) => list.find((p) => p.name === n)!;

  it("keeps the names as written, most used first", () => {
    expect(list[0]!.name).toBe("TVT");
    expect(list.map((p) => p.name)).toContain("SALEM FDC");
  });

  it("ties plant codes to the plant's names and spellings", () => {
    expect(get("ARAKKONAM").code).toBe("AKM");
    expect(get("ARAKONAM").code).toBe("AKM");
    expect(get("AKM").code).toBe("AKM");
    expect(get("AKM").aliases.sort()).toEqual(["ARAKKONAM", "ARAKONAM"]);
    expect(get("PERAMBALUR TCR").code).toBe("TCR");
    expect(get("TCR").aliases).toEqual(["PERAMBALUR TCR"]);
  });

  it("gives no code to supplier pickups billed to a plant", () => {
    expect(get("EXEL RUBBER").code).toBeNull();
    expect(get("COCHIN PORT").code).toBeNull();
    expect(get("SALEM FDC").code).toBeNull();
  });

  it("finds a place by code, name or another spelling", () => {
    expect(placeMatch(get("ARAKKONAM"), "akm")).toBeGreaterThan(0);
    expect(placeMatch(get("AKM"), "arak")).toBeGreaterThan(0);
    expect(placeMatch(get("SALEM FDC"), "fdc")).toBeGreaterThan(0);
    expect(placeMatch(get("SALEM FDC"), "trichy")).toBe(0);
    expect(placeMatch(get("TVT"), "tvt")).toBeGreaterThan(placeMatch(get("TVT"), "t"));
  });

  it("spots near-duplicate spellings, not different short codes", () => {
    expect(closeSpelling("Arakonam", "ARAKKONAM")).toBe(true);
    expect(closeSpelling("salem  fdc", "SALEM FDC")).toBe(true);
    expect(closeSpelling("TCR", "TCC")).toBe(false);
    expect(closeSpelling("TRICHY FDC", "SALEM FDC")).toBe(false);
  });
});

describe("typical lane amount", () => {
  it("takes the most frequent amount, the latest on a tie", () => {
    expect(typicalAmount([{ amount: 1500, at: 1 }, { amount: 1500, at: 2 }, { amount: 700, at: 3 }])).toEqual({ amount: 1500, min: 700, max: 1500, count: 3 });
    expect(typicalAmount([{ amount: 1440, at: 1 }, { amount: 2000, at: 5 }])?.amount).toBe(2000);
    expect(typicalAmount([{ amount: 0, at: 1 }])).toBeNull();
  });
});
