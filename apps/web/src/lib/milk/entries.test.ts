import { describe, expect, it } from "vitest";
import { checkDiesel, checkOdometer, checkReefer, entrySummary, sortEntries, type MilkEntry } from "./entries";

const diesel = { vehicleId: "v1", litres: "180", price: "94.5", odometer: "120450", station: "Hosur bunk" };

describe("diesel entry", () => {
  it("saves a correct bill with numbers", () => {
    expect(checkDiesel(diesel, 300)).toEqual({ errors: {}, value: { litres: 180, pricePerLitre: 94.5, odometerKm: 120450, station: "Hosur bunk" } });
  });
  it("says what is wrong, in plain words", () => {
    const { errors, value } = checkDiesel({ vehicleId: "", litres: "abc", price: "9", odometer: "12.5", station: " " });
    expect(value).toBeNull();
    expect(Object.keys(errors).sort()).toEqual(["litres", "odometer", "price", "station", "vehicleId"]);
  });
  it("refuses more litres than the tank holds", () => {
    expect(checkDiesel({ ...diesel, litres: "320" }, 300).errors.litres).toContain("300 L");
  });
  it("reads numbers typed with commas", () => {
    expect(checkDiesel({ ...diesel, odometer: "1,20,450" }, 300).value?.odometerKm).toBe(120450);
  });
});

describe("reefer reading", () => {
  const now = Date.parse("2026-12-23T06:00:00Z");
  it("saves a reading taken before now", () => {
    expect(checkReefer({ vehicleId: "v1", readAt: "2026-12-23T05:30:00Z", tempC: "-2.5" }, now).value).toEqual({ tempC: -2.5, readAt: "2026-12-23T05:30:00.000Z" });
  });
  it("refuses a reading in the future or out of range", () => {
    const { errors } = checkReefer({ vehicleId: "v1", readAt: "2026-12-23T08:00:00Z", tempC: "80" }, now);
    expect(errors.readAt).toBeDefined();
    expect(errors.tempC).toBeDefined();
  });
});

describe("trip odometer", () => {
  it("needs closing km after opening km", () => {
    expect(checkOdometer({ tripId: "t1", open: "1000", close: "900" }).errors.close).toContain("more than opening");
    expect(checkOdometer({ tripId: "t1", open: "1000", close: "1400" }).value).toEqual({ openKm: 1000, closeKm: 1400 });
  });
  it("flags an impossible trip length", () => {
    expect(checkOdometer({ tripId: "t1", open: "1000", close: "9000" }).errors.close).toBeDefined();
  });
});

describe("entry list", () => {
  it("lists the newest first, with a short line each", () => {
    const a: MilkEntry = { id: "a", kind: "odometer", vehicleId: "v", at: "2026-12-23T05:00:00Z", by: "x", tripId: "T1", openKm: 1000, closeKm: 1250 };
    const b: MilkEntry = { id: "b", kind: "reefer", vehicleId: "v", at: "2026-12-23T06:00:00Z", by: "x", readAt: "2026-12-23T06:00:00Z", tempC: 3, loaded: true };
    expect(sortEntries([a, b]).map((e) => e.id)).toEqual(["b", "a"]);
    expect(entrySummary(a)).toContain("250 km");
  });
});
