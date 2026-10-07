import { describe, expect, it } from "vitest";
import { Money, MoneyError } from "./money";

describe("Money", () => {
  it("adds without floating-point drift", () => {
    expect(Money.of("0.10", "INR").add(Money.of("0.20", "INR")).toString()).toBe("0.30");
  });

  it("rejects fractional numbers and malformed strings", () => {
    expect(() => Money.of(0.1, "INR")).toThrow(MoneyError);
    expect(() => Money.of("12,50", "INR")).toThrow(MoneyError);
    expect(() => Money.of("1e5", "INR")).toThrow(MoneyError);
  });

  it("rejects mixing currencies and unknown currencies", () => {
    expect(() => Money.of("1", "INR").add(Money.of("1", "AED"))).toThrow(MoneyError);
    expect(() => Money.of("1", "XYZ").toString()).toThrow(MoneyError);
  });

  it("rounds half-up to the minor unit", () => {
    expect(Money.of("10.005", "INR").round().toString()).toBe("10.01");
    expect(Money.of("10.004", "INR").round().toString()).toBe("10.00");
    expect(Money.of("-10.005", "INR").round().toString()).toBe("-10.01");
  });

  it("computes tax at a decimal rate", () => {
    // 18% GST split as 9% CGST + 9% SGST on 1,234.57
    const base = Money.of("1234.57", "INR");
    expect(base.multiply("0.09").round().toString()).toBe("111.11");
  });

  it("allocates without losing a paisa", () => {
    const parts = Money.of("100.00", "INR").allocate([1, 1, 1]);
    expect(parts.map(String)).toEqual(["33.34", "33.33", "33.33"]);
    expect(Money.sum(parts, "INR").toString()).toBe("100.00");
  });

  it("allocates by uneven ratios and skips zero weights", () => {
    const parts = Money.of("10.00", "INR").allocate(["0.5", "0", "0.25", "0.25"]);
    expect(Money.sum(parts, "INR").toString()).toBe("10.00");
    expect(parts[1]!.isZero()).toBe(true);
  });

  it("allocates negative amounts (reversals)", () => {
    const parts = Money.of("-0.05", "INR").allocate([1, 1]);
    expect(Money.sum(parts, "INR").toString()).toBe("-0.05");
  });

  it("compares and serializes", () => {
    const a = Money.of("5", "INR");
    expect(a.compare(Money.of("5.00", "INR"))).toBe(0);
    expect(a.equals(Money.of("5.00", "INR"))).toBe(true);
    expect(JSON.stringify(a)).toBe('{"amount":"5.00","currency":"INR"}');
  });
});
