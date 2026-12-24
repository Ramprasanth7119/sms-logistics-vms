import { describe, expect, it } from "vitest";
import { findClient, pickClients, pickExternal } from "./clients";

describe("pickClients", () => {
  it("offers only MRF, Apollo, Apollo DC and Milk, in that order", () => {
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
      { id: "5", label: "Milk" },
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
      { id: "5", name: "MILK" },
    ];
    expect(pickExternal(all)).toEqual([
      { id: "1", label: "BRITANNIA" },
      { id: "4", label: "FREIGHT TIGER" },
    ]);
  });
});

describe("findClient", () => {
  const all = [
    { id: "1", name: "Vel Agencies" },
    { id: "2", name: "APOLLO TYRES" },
  ];
  it("finds a typed name without case or spacing, and a main client in any spelling", () => {
    expect(findClient(all, " vel  agencies ")?.id).toBe("1");
    expect(findClient(all, "Apollo")?.id).toBe("2");
  });
  it("finds nothing for a new name or a main client that is not set up", () => {
    expect(findClient(all, "Sree Traders")).toBeUndefined();
    expect(findClient(all, "MRF")).toBeUndefined();
  });
});
