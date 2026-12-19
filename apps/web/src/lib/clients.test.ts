import { describe, expect, it } from "vitest";
import { pickClients, pickExternal } from "./clients";

describe("pickClients", () => {
  it("offers only MRF, Apollo and Apollo DC, in that order", () => {
    const all = [
      { id: "1", name: "BRITANNIA INDUSTRIES LIMITED" },
      { id: "2", name: "Apollo-DC" },
      { id: "3", name: "Apollo Tyres " },
      { id: "4", name: "MRF" },
      { id: "5", name: "Milk" },
    ];
    expect(pickClients(all)).toEqual([
      { id: "4", label: "MRF" },
      { id: "3", label: "Apollo" },
      { id: "2", label: "Apollo DC" },
    ]);
  });

  it("offers a client once and leaves out one that does not exist yet", () => {
    expect(pickClients([{ id: "1", name: "Apollo" }, { id: "2", name: "APOLLO TYRES" }])).toEqual([{ id: "2", label: "Apollo" }]);
    expect(pickClients([])).toEqual([]);
  });
});

describe("pickExternal", () => {
  it("keeps every other customer available, so a 3PL customer can still be invoiced", () => {
    const all = [
      { id: "1", name: "BRITANNIA" },
      { id: "2", name: "MRF" },
      { id: "3", name: "Apollo Tyres" },
      { id: "4", name: "FREIGHT TIGER" },
    ];
    expect(pickExternal(all)).toEqual([
      { id: "1", label: "BRITANNIA" },
      { id: "4", label: "FREIGHT TIGER" },
    ]);
  });
});
