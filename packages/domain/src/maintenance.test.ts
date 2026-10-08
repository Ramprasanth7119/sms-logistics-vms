import { describe, expect, it } from "vitest";
import { maintenanceStatus, nextDue, reminderStage } from "./maintenance";

describe("maintenance", () => {
  it("schedules the next service by days and by km", () => {
    expect(nextDue({ intervalDays: 90, intervalKm: 10000 }, "2026-10-01", 52000)).toEqual({ nextDueOn: "2026-12-30", nextDueKm: 62000 });
    expect(nextDue({ intervalDays: null, intervalKm: 15000 }, "2026-10-01", null)).toEqual({ nextDueOn: null, nextDueKm: null });
  });

  it("is due by whichever comes first", () => {
    const plan = { nextDueOn: "2026-12-30", nextDueKm: 62000, remindDays: 7, remindKm: 500 };
    expect(maintenanceStatus(plan, "2026-10-08", 55000)).toEqual({ status: "ok", daysLeft: 83, kmLeft: 7000 });
    expect(maintenanceStatus(plan, "2026-10-08", 61600).status).toBe("due_soon");
    expect(maintenanceStatus(plan, "2026-12-25", 55000).status).toBe("due_soon");
    expect(maintenanceStatus(plan, "2026-10-08", 62100)).toMatchObject({ status: "overdue", kmLeft: -100 });
    expect(maintenanceStatus(plan, "2027-01-02", null)).toMatchObject({ status: "overdue", daysLeft: -3, kmLeft: null });
  });

  it("steps document reminders at 30, 15, 7, 1 days and on the expiry day", () => {
    expect(reminderStage(40)).toBeNull();
    expect(reminderStage(30)).toBe("30");
    expect(reminderStage(16)).toBe("30");
    expect(reminderStage(12)).toBe("15");
    expect(reminderStage(1)).toBe("1");
    expect(reminderStage(0)).toBe("0");
    expect(reminderStage(-2)).toBe("expired");
    expect(reminderStage(50, [60, 10])).toBe("60");
  });
});
