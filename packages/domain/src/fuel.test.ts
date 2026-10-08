import { describe, expect, it } from "vitest";
import { detectFuelChange, efficiency, fuelTransactionFlags, isAbnormalMileage } from "./fuel";

const at = (min: number) => new Date(Date.UTC(2026, 9, 8, 6, min));

describe("fuel level changes", () => {
  it("detects a refill and ignores normal consumption", () => {
    expect(detectFuelChange({ at: at(0), litres: 80, speedKph: 0 }, { at: at(10), litres: 260, speedKph: 0 }, 300)).toEqual({ kind: "refill", litres: 180, stationary: true });
    expect(detectFuelChange({ at: at(0), litres: 200, speedKph: 45 }, { at: at(30), litres: 190, speedKph: 45 }, 300)).toBeNull();
  });

  it("flags a sudden drop, noting when the vehicle stood still", () => {
    expect(detectFuelChange({ at: at(0), litres: 220, speedKph: 0 }, { at: at(8), litres: 160, speedKph: 0 }, 300)).toEqual({ kind: "drop", litres: 60, stationary: true });
    expect(detectFuelChange({ at: at(0), litres: 220, speedKph: 40 }, { at: at(5), litres: 180, speedKph: 40 }, 300)).toEqual({ kind: "drop", litres: 40, stationary: false });
  });

  it("does not compare readings far apart", () => {
    expect(detectFuelChange({ at: at(0), litres: 220, speedKph: 0 }, { at: at(90), litres: 120, speedKph: 0 }, 300)).toBeNull();
  });
});

describe("efficiency", () => {
  it("computes km/l, cost per km and daily figures", () => {
    expect(efficiency(1200, 300, 28_500, 10)).toEqual({ distanceKm: 1200, litres: 300, cost: 28_500, kmPerLitre: 4, costPerKm: 23.75, litresPerDay: 30, costPerDay: 2850 });
    expect(efficiency(0, 50, 4700, 1)).toMatchObject({ kmPerLitre: null, costPerKm: null });
  });

  it("recognises abnormal mileage for the vehicle type", () => {
    expect(isAbnormalMileage(4.2, "hcv")).toBe(false);
    expect(isAbnormalMileage(1.5, "hcv")).toBe(true);
    expect(isAbnormalMileage(9, "hcv")).toBe(true);
  });

  it("flags implausible fills", () => {
    expect(fuelTransactionFlags({ litres: 420, pricePerLitre: 94, odometerKm: 1000, capacityLitres: 300, lastOdometerKm: 1200, typicalPrice: 93 })).toEqual(["over_capacity", "odometer_behind"]);
    expect(fuelTransactionFlags({ litres: 120, pricePerLitre: 120, odometerKm: 6000, capacityLitres: 300, lastOdometerKm: 1200, typicalPrice: 93 })).toEqual(["odometer_jump", "price_unusual"]);
  });
});
