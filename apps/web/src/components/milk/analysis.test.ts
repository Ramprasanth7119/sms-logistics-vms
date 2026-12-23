import { describe, expect, it } from "vitest";
import { inrShort } from "./analysis";

describe("Milk analysis figure tiles", () => {
  it("shows large rupee totals in crore or lakh, and small ones in full", () => {
    expect(inrShort(15_694_990)).toBe("₹1.57 Cr");
    expect(inrShort(2_998_351)).toBe("₹29.98 L");
    expect(inrShort(-250_000)).toBe("−₹2.50 L");
    expect(inrShort(42_500)).toBe("₹42,500");
  });
});
