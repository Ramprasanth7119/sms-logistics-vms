import { describe, expect, it } from "vitest";
import { holderOnDate, matchCard, normalizeCardNumber } from "./cards";

const history = [
  { vehicleId: "v1", from: "2026-01-01", to: "2026-03-01" },
  { vehicleId: "v2", from: "2026-03-01", to: "2026-06-15" },
  { vehicleId: "v1", from: "2026-06-15", to: null },
];

describe("holderOnDate", () => {
  it("finds the vehicle that held the card on the day", () => {
    expect(holderOnDate(history, "2026-02-10")?.vehicleId).toBe("v1");
    expect(holderOnDate(history, "2026-04-01")?.vehicleId).toBe("v2");
    expect(holderOnDate(history, "2026-12-17")?.vehicleId).toBe("v1");
  });

  it("treats the start day as held and the end day as handed over (half-open)", () => {
    expect(holderOnDate(history, "2026-01-01")?.vehicleId).toBe("v1");
    expect(holderOnDate(history, "2026-02-28")?.vehicleId).toBe("v1");
    expect(holderOnDate(history, "2026-03-01")?.vehicleId).toBe("v2");
    expect(holderOnDate(history, "2026-06-15")?.vehicleId).toBe("v1");
  });

  it("returns null before the first holding, in a gap, and for an empty history", () => {
    expect(holderOnDate(history, "2025-12-31")).toBeNull();
    expect(holderOnDate([{ vehicleId: "v1", from: "2026-01-01", to: "2026-02-01" }, { vehicleId: "v2", from: "2026-03-01", to: null }], "2026-02-15")).toBeNull();
    expect(holderOnDate([], "2026-01-01")).toBeNull();
  });

  it("lets the later start win if two holdings overlap", () => {
    const overlap = [
      { vehicleId: "a", from: "2026-01-01", to: null },
      { vehicleId: "b", from: "2026-02-01", to: null },
    ];
    expect(holderOnDate(overlap, "2026-02-05")?.vehicleId).toBe("b");
    expect(holderOnDate(overlap, "2026-01-05")?.vehicleId).toBe("a");
  });
});

describe("matchCard", () => {
  it("flags an unknown card and a card nobody held", () => {
    expect(matchCard(null, "2026-01-01")).toEqual({ vehicleId: null, flag: "unknown_card" });
    expect(matchCard({ history: [] }, "2026-01-01")).toEqual({ vehicleId: null, flag: "no_holder" });
    expect(matchCard({ history }, "2026-04-01")).toEqual({ vehicleId: "v2", flag: null });
  });
});

describe("normalizeCardNumber", () => {
  it("ignores spaces, dashes and case", () => {
    expect(normalizeCardNumber(" ab 12-34 ")).toBe("AB1234");
  });
});
