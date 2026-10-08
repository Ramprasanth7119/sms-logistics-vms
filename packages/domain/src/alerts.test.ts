import { describe, expect, it } from "vitest";
import { allHold, BUILT_IN_RULES, cooledDown, distanceToPathKm, evaluateCondition, holdFor, localHour, mergeRule, quietHoursEnd } from "./alerts";
import { destination } from "./geo";

describe("rule hierarchy", () => {
  const base = BUILT_IN_RULES.overspeed;

  it("lets a vendor and then a vehicle override only what they set", () => {
    const vendor = { params: { speedKph: 70 }, channels: ["in_app", "telegram"] as const };
    const vehicle = { params: { durationS: 10 }, cooldownMinutes: 5 };
    const r = mergeRule(base, { ...vendor, channels: [...vendor.channels] }, vehicle);
    expect(r.params).toEqual({ speedKph: 70, durationS: 10 });
    expect(r.channels).toEqual(["in_app", "telegram"]);
    expect(r.cooldownMinutes).toBe(5);
    expect(r.severity).toBe(base.severity);
    expect(r.recipients).toEqual(base.recipients);
  });

  it("disables for one vehicle without touching the base", () => {
    expect(mergeRule(base, null, { enabled: false }).enabled).toBe(false);
    expect(base.enabled).toBe(true);
    expect(mergeRule(base, { enabled: false }, { enabled: true }).enabled).toBe(true);
  });

  it("ignores null parameters and switches escalation off with zero minutes", () => {
    const r = mergeRule(BUILT_IN_RULES.driver_event, { params: { events: null } as never, escalation: { afterMinutes: 0, roles: [] } });
    expect(r.params.events).toEqual(BUILT_IN_RULES.driver_event.params.events);
    expect(r.escalation).toBeNull();
  });
});

describe("custom conditions", () => {
  it("compares numbers, booleans and hour ranges that wrap midnight", () => {
    expect(evaluateCondition({ metric: "speedKph", op: "gt", value: 60 }, { speedKph: 61 })).toBe(true);
    expect(evaluateCondition({ metric: "speedKph", op: "gt", value: 60 }, { speedKph: 60 })).toBe(false);
    expect(evaluateCondition({ metric: "speedKph", op: "gt", value: 60 }, {})).toBe(false);
    expect(evaluateCondition({ metric: "tripActive", op: "eq", value: true }, { tripActive: true })).toBe(true);
    expect(evaluateCondition({ metric: "motion", op: "neq", value: "moving" }, { motion: "idle" })).toBe(true);
    const night = { metric: "localHour", op: "between", value: [22, 5] } as const;
    expect(evaluateCondition({ ...night, value: [22, 5] }, { localHour: 23 })).toBe(true);
    expect(evaluateCondition({ ...night, value: [22, 5] }, { localHour: 3 })).toBe(true);
    expect(evaluateCondition({ ...night, value: [22, 5] }, { localHour: 12 })).toBe(false);
    expect(allHold([], { speedKph: 1 })).toBe(false);
  });

  it("fires only after the condition held for the whole period", () => {
    const t0 = new Date("2026-10-08T10:00:00Z");
    let s = holdFor(null, true, t0, 30);
    expect(s).toEqual({ since: t0.toISOString(), due: false });
    s = holdFor(s.since, true, new Date(t0.getTime() + 20_000), 30);
    expect(s.due).toBe(false);
    expect(holdFor(s.since, true, new Date(t0.getTime() + 30_000), 30).due).toBe(true);
    expect(holdFor(s.since, false, new Date(t0.getTime() + 31_000), 30)).toEqual({ since: null, due: false });
  });
});

describe("notification timing", () => {
  it("respects the cooldown", () => {
    const now = new Date("2026-10-08T10:00:00Z");
    expect(cooledDown(null, 30, now)).toBe(true);
    expect(cooledDown(new Date(now.getTime() - 29 * 60_000), 30, now)).toBe(false);
    expect(cooledDown(new Date(now.getTime() - 30 * 60_000), 30, now)).toBe(true);
  });

  it("holds non-critical messages until quiet hours end, in the organization's time zone", () => {
    const q = { start: "22:00", end: "06:00", bypassSeverity: "critical" as const };
    const lateIst = new Date("2026-10-08T17:30:00Z"); // 23:00 IST
    expect(localHour(lateIst, "Asia/Kolkata")).toBe(23);
    expect(quietHoursEnd(q, "warning", lateIst, "Asia/Kolkata")?.toISOString()).toBe("2026-10-09T00:30:00.000Z"); // 06:00 IST
    expect(quietHoursEnd(q, "critical", lateIst, "Asia/Kolkata")).toBeNull();
    expect(quietHoursEnd(q, "warning", new Date("2026-10-08T06:30:00Z"), "Asia/Kolkata")).toBeNull(); // 12:00 IST
    expect(quietHoursEnd(null, "info", lateIst, "Asia/Kolkata")).toBeNull();
  });
});

describe("route deviation", () => {
  it("measures the distance to the nearest leg of the route", () => {
    const a = { lat: 13.0, lng: 80.0 };
    const b = destination(a, 0, 100);
    const mid = destination(a, 0, 50);
    expect(distanceToPathKm(mid, [a, b])).toBeLessThan(0.1);
    expect(distanceToPathKm(destination(mid, 90, 20), [a, b])).toBeCloseTo(20, 0);
    expect(distanceToPathKm(destination(b, 0, 10), [a, b])).toBeCloseTo(10, 0);
    expect(distanceToPathKm(a, [])).toBeNull();
  });
});
