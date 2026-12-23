// "server-only" throws outside a React Server bundle; it is a marker only.
import { DESK_MONEY_FIELDS, importDefsFor, withoutMoney } from "@vms/contracts";
import { describe, expect, it, vi } from "vitest";
import { assertDeskDataset, deskClientProblem, deskMessage, deskSheetPreview, moneyColumns } from "./desk-import";

vi.mock("server-only", () => ({}));

const customers = new Map([
  ["MRF", "c-mrf"],
  ["APOLLO", "c-apollo"],
]);

describe("desk import rules", () => {
  it("lets a row through only for the desk's own client, any case and spacing", () => {
    const desk = { customerIds: ["c-mrf"] };
    expect(deskClientProblem("  mrf ", customers, desk)).toBeNull();
    expect(deskClientProblem("Apollo", customers, desk)).toBe("Not one of your clients.");
    expect(deskClientProblem("New Co", customers, desk)).toBe("Client not found: ask the office.");
    expect(deskClientProblem("", customers, desk)).toMatch(/empty/);
  });

  it("allows bookings only", () => {
    expect(() => assertDeskDataset("bookings")).not.toThrow();
    for (const d of ["indents", "trucks", "fuel", "expenses", "rates"] as const) expect(() => assertDeskDataset(d)).toThrow();
  });

  it("offers a desk bookings without any money field", () => {
    const defs = importDefsFor(true);
    expect(defs.map((d) => d.key)).toEqual(["bookings"]);
    for (const f of DESK_MONEY_FIELDS) expect(defs[0]!.fields.some((x) => x.key === f)).toBe(false);
    expect(defs[0]!.fields.some((x) => x.key === "consignor")).toBe(true);
    expect(importDefsFor(false).length).toBeGreaterThan(1);
  });

  it("drops money columns from a mapping", () => {
    expect(withoutMoney({ date: 0, freightamount: 3, tripadvance: 4, vehicleno: 1 })).toEqual({ date: 0, vehicleno: 1 });
  });

  it("blanks money columns in the preview and removes them from the suggestion", () => {
    const out = deskSheetPreview({
      name: "S",
      rowCount: 1,
      headerRow: 1,
      columns: [
        { index: 0, header: "Vehicle No", samples: ["TN01"] },
        { index: 1, header: "Freight Amount", samples: ["25000"] },
      ],
      sample: [{ row: 2, cells: ["TN01", "25000"] }],
      suggestion: { dataset: "bookings", score: 2, mapping: { vehicleno: 0, freightamount: 1 } },
    });
    expect(out.columns[1]!.samples).toEqual([]);
    expect(out.sample[0]!.cells).toEqual(["TN01", ""]);
    expect(out.suggestion.mapping).toEqual({ vehicleno: 0 });
    expect([...moneyColumns(["Vehicle No", "Freight Amount", "Toll"])]).toEqual([1, 2]);
  });

  it("drops a non-bookings suggestion", () => {
    const out = deskSheetPreview({ name: "S", rowCount: 0, headerRow: 1, columns: [], sample: [], suggestion: { dataset: "fuel", score: 3, mapping: { litres: 1 } } });
    expect(out.suggestion).toEqual({ dataset: null, score: 0, mapping: {} });
  });

  it("rewrites messages for a desk", () => {
    expect(deskMessage("1 · TN01 · A → B · completed · freight ₹5,000 differs from rate card ₹6,000")).toBe("1 · TN01 · A → B · completed");
    expect(deskMessage("x · TN01: vehicles TN01 not in VMS yet: allow new records to add them")).toMatch(/Ask the office to add new drivers or trucks first/);
  });
});
