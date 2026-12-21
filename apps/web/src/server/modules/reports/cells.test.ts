import { describe, expect, it } from "vitest";
import { reportCell, reportCsvValue } from "./cells";

// 00:00 on 19 December in India
const MIDNIGHT_IST = "2026-12-18T18:30:00.000Z";

describe("report times", () => {
  it("writes Indian time in Excel, not UTC", () => {
    expect((reportCell("datetime", MIDNIGHT_IST) as Date).toISOString()).toBe("2026-12-19T00:00:00.000Z");
  });

  it("writes Indian time in the CSV, not UTC", () => {
    expect(reportCsvValue("datetime", MIDNIGHT_IST)).toBe("2026-12-19 00:00");
  });

  it("leaves plain dates, amounts, text and blanks as they are", () => {
    expect((reportCell("date", "2026-12-19") as Date).toISOString()).toBe("2026-12-19T00:00:00.000Z");
    expect(reportCell("money", "12.50")).toBe(12.5);
    expect(reportCell("datetime", null)).toBeNull();
    // a bunk name in the time column of a heading row
    expect(reportCell("datetime", "Station 5")).toBe("Station 5");
    expect(reportCsvValue("datetime", "Station 5")).toBe("Station 5");
    expect(reportCsvValue("date", "2026-12-19")).toBe("2026-12-19");
    expect(reportCsvValue("datetime", null)).toBeNull();
  });
});
