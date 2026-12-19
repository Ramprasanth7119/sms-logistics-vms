import { settlementInput } from "@vms/contracts";
import { describe, expect, it } from "vitest";
import { leftToSettle } from "./advance-balance";

describe("leftToSettle", () => {
  it("gives a clean amount the server accepts, not 900.4000000000001", () => {
    const left = leftToSettle({ outstanding: "1200.50", pending: "300.10" });
    expect(left).toBe(900.4);
    expect(settlementInput.safeParse({ kind: "recovery", mode: "cash", amount: left }).success).toBe(true);
  });

  it("is never below zero, and zero without a balance", () => {
    expect(leftToSettle({ outstanding: "100.00", pending: "150.00" })).toBe(0);
    expect(leftToSettle(null)).toBe(0);
  });
});
