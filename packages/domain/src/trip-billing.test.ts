import { describe, expect, it } from "vitest";
import { isPaymentDueSoon, paymentDaysLeft, reminderCutoff, tripDueDate } from "./trip-billing";

describe("trip payment dates", () => {
  it("due date is the bill date plus the credit days, across month and year ends", () => {
    expect(tripDueDate("2026-12-17", 0)).toBe("2026-12-17");
    expect(tripDueDate("2026-12-17", 15)).toBe("2027-01-01");
    expect(tripDueDate("2028-02-20", 10)).toBe("2028-03-01");
  });
  it("counts the days left, negative when overdue", () => {
    expect(paymentDaysLeft("2026-12-20", "2026-12-17")).toBe(3);
    expect(paymentDaysLeft("2026-12-17", "2026-12-17")).toBe(0);
    expect(paymentDaysLeft("2026-12-15", "2026-12-17")).toBe(-2);
  });
  it("reminds at 3 days or fewer, including overdue, not at 4", () => {
    expect(isPaymentDueSoon(4)).toBe(false);
    expect(isPaymentDueSoon(3)).toBe(true);
    expect(isPaymentDueSoon(-5)).toBe(true);
    expect(reminderCutoff("2026-12-30")).toBe("2027-01-02");
  });
});
