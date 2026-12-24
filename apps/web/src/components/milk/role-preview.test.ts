import { describe, expect, it } from "vitest";
import { milkPageAccess } from "./role-preview";

describe("Milk role preview", () => {
  const rows = milkPageAccess();
  it("gives the admin every Milk page and other logins none", () => {
    expect(rows.every((r) => r.open.admin)).toBe(true);
    expect(rows.some((r) => r.open.others)).toBe(false);
  });
  it("keeps admin-only pages from the Milk desk, and gives it every other Milk page", () => {
    for (const r of rows) expect(r.open.milk_desk, r.href).toBe(!r.adminOnly);
    expect(rows.filter((r) => r.adminOnly).map((r) => r.href)).toEqual(["/milk/analysis", "/milk/profitability", "/milk/reconciliation", "/milk/roles", "/milk/roadmap"]);
  });
  it("gives an MRF or Apollo desk no Milk page", () => {
    expect(rows.some((r) => r.open.other_desk)).toBe(false);
  });
});
