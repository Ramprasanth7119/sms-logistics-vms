import { describe, expect, it } from "vitest";
import { isPaymentDueSoon, paymentDaysLeft, paymentProgress, proRataReceived, reminderCutoff, tripDueDate } from "./trip-billing";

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

describe("part payment of a trip", () => {
  it("tells none, part, full and invalid amounts apart", () => {
    expect(paymentProgress("5000", "0")).toBe("none");
    expect(paymentProgress("5000", "2000.50")).toBe("part");
    expect(paymentProgress("5000", "4999.99")).toBe("part");
    expect(paymentProgress("5000", "5000")).toBe("full");
    expect(paymentProgress("5000", "6000")).toBe("full");
    expect(paymentProgress("5000", "-1")).toBe("invalid");
    expect(paymentProgress("5000", "abc")).toBe("invalid");
  });
  it("spreads a part-paid invoice over a trip pro rata and keeps it below the freight", () => {
    expect(proRataReceived("1000", "590", "1180")).toBe("500.00");
    expect(proRataReceived("1000", "1179.99", "1180")).toBe("999.99");
    expect(proRataReceived("0", "590", "1180")).toBe("0.00");
  });
});
