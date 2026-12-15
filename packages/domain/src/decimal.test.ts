import { describe, expect, it } from "vitest";
import { compareDecimals, decOut, fixed, fixedOrNull, multiply, subtractDecimals, sumDecimals } from "./decimal";

// Deterministic pseudo-random amounts (no extra dependency): a small linear congruential generator.
function amounts(seed: number, count: number): string[] {
  let x = seed;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const paise = (x % 10_000_000) - 2_000_000;
    out.push((paise / 100).toFixed(2));
  }
  return out;
}

describe("decimal strings", () => {
  it("rounds half away from zero", () => {
    expect(fixed("1.005")).toBe("1.01");
    expect(fixed("-1.005")).toBe("-1.01");
    expect(fixed("2.344")).toBe("2.34");
    expect(fixed("12", 1)).toBe("12.0");
    expect(fixed("1.2E+3")).toBe("1200.00");
    expect(decOut(undefined)).toBe("0.00");
    expect(fixedOrNull(null)).toBeNull();
  });

  it("refuses text that is not a number", () => {
    expect(() => fixed("12,500")).toThrow();
    expect(() => fixed("abc")).toThrow();
    expect(() => fixed("")).toThrow();
  });

  it("sums 10,000 amounts exactly, matching whole paise", () => {
    for (const seed of [1, 7, 42, 2026]) {
      const list = amounts(seed, 10_000);
      const paise = list.reduce((t, a) => t + BigInt(a.replace(".", "")), BigInt(0));
      expect(sumDecimals(list)).toBe(fixed(`${paise}E-2`));
      // floating point gets this wrong for some lists; the exact sum never does
      expect(compareDecimals(subtractDecimals(sumDecimals(list), fixed(`${paise}E-2`)), "0")).toBe(0);
    }
  });

  it("multiplies exactly", () => {
    expect(multiply("94.37", "52.61", 2)).toBe("4964.81");
    expect(multiply("0.1", "0.2", 2)).toBe("0.02");
  });
});
