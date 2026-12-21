import { describe, expect, it } from "vitest";
import { formatMoneyExact } from "./format";

describe("formatMoneyExact", () => {
  it("shows the paise only when there are any", () => {
    expect(formatMoneyExact("1200.55")).toBe("₹1,200.55");
    expect(formatMoneyExact("1200.5")).toBe("₹1,200.50");
    expect(formatMoneyExact("250000.00")).toBe("₹2,50,000");
  });
});
