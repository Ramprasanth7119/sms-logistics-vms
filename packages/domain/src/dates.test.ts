import { describe, expect, it } from "vitest";
import { addMonths, dayOf, lastDayOfMonth, monthRange, nextMonth, zonedMidnight } from "./dates";

const local = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

describe("monthRange", () => {
  const months = Array.from({ length: 24 }, (_, i) => addMonths("2026-01", i));
  for (const tz of ["Asia/Kolkata", "Europe/London", "America/New_York"]) {
    it(`runs from the 1st 00:00 to the next 1st 00:00 local time for 24 months (${tz})`, () => {
      for (const m of months) {
        const r = monthRange(m, tz);
        expect(local(r.start, tz)).toBe(`${m}-01, 00:00`);
        expect(local(r.end, tz)).toBe(`${nextMonth(m)}-01, 00:00`);
      }
    });
  }

  it("includes 31 October 23:00 in India in October", () => {
    const r = monthRange("2026-10", "Asia/Kolkata");
    const late = new Date("2026-10-31T23:00:00+05:30");
    expect(late >= r.start && late < r.end).toBe(true);
    expect(r.last).toBe("2026-10-31");
  });

  it("knows month lengths, leap years included", () => {
    expect(lastDayOfMonth("2026-02")).toBe("2026-02-28");
    expect(lastDayOfMonth("2028-02")).toBe("2028-02-29");
    expect(lastDayOfMonth("2026-12")).toBe("2026-12-31");
    expect(lastDayOfMonth("2026-04")).toBe("2026-04-30");
    expect(nextMonth("2026-12")).toBe("2027-01");
    expect(addMonths("2026-01", -11)).toBe("2025-02");
  });
});

describe("dayOf", () => {
  it("puts 1 January 00:10 in India in the new year", () => {
    expect(dayOf(new Date("2027-01-01T00:10:00+05:30"), "Asia/Kolkata")).toBe("2027-01-01");
    expect(new Date("2027-01-01T00:10:00+05:30").getUTCFullYear()).toBe(2026);
  });
  it("matches zonedMidnight", () => {
    expect(dayOf(zonedMidnight("2026-03-08", "America/New_York"), "America/New_York")).toBe("2026-03-08");
  });
});
