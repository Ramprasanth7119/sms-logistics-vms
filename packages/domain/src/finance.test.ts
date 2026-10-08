import { describe, expect, it } from "vitest";
import { ageBucket, allocateAmount, financialYear, invoiceNumber, invoiceTotals, lineTotals, paymentStatus, taxTypeFor } from "./finance";

describe("finance", () => {
  it("numbers invoices by Indian financial year", () => {
    expect(financialYear("2026-03-31")).toBe("2025-26");
    expect(financialYear("2026-04-01")).toBe("2026-27");
    expect(invoiceNumber("2026-10-08", 42)).toBe("INV/2026-27/00042");
  });

  it("chooses CGST+SGST within a state and IGST across states", () => {
    expect(taxTypeFor("33AAACC1234A1Z9", "33")).toBe("intra");
    expect(taxTypeFor("33AAACC1234A1Z9", "29")).toBe("inter");
    expect(taxTypeFor(null, "33")).toBe("inter");
  });

  it("calculates line and invoice totals exactly", () => {
    expect(lineTotals({ quantity: "152.4", rate: "42.50", gstRate: "12" })).toEqual({ amount: "6477.00", discount: "0.00", taxable: "6477.00", taxAmount: "777.24" });
    const lines = [
      { quantity: "1", rate: "18500.00", gstRate: "12" },
      { quantity: "3", rate: "333.33", discount: "0.99", gstRate: "12" },
    ];
    expect(invoiceTotals(lines, "intra")).toEqual({ subtotal: "19499.99", discount: "0.99", taxable: "19499.00", cgst: "1169.94", sgst: "1169.94", igst: "0.00", total: "21838.88" });
    expect(invoiceTotals(lines, "inter")).toMatchObject({ cgst: "0.00", sgst: "0.00", igst: "2339.88", total: "21838.88" });
  });

  it("splits odd paise to SGST and allocates without losing paise", () => {
    expect(invoiceTotals([{ quantity: "1", rate: "100.05", gstRate: "5" }], "intra")).toMatchObject({ cgst: "2.50", sgst: "2.50" });
    const parts = allocateAmount("1000.00", [1, 1, 1]);
    expect(parts).toEqual(["333.34", "333.33", "333.33"]);
  });

  it("ages dues and derives payment status", () => {
    expect(ageBucket("2026-10-10", "2026-10-08")).toBe("current");
    expect(ageBucket("2026-09-01", "2026-10-08")).toBe("31-60");
    expect(ageBucket("2026-01-01", "2026-10-08")).toBe("90+");
    expect(paymentStatus("1000.00", "0")).toBe("unpaid");
    expect(paymentStatus("1000.00", "400.00")).toBe("partially_paid");
    expect(paymentStatus("1000.00", "1000.00")).toBe("paid");
  });
});
