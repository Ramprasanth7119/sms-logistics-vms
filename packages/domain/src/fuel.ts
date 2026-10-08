// Fuel (specification 08): sensor-based refill / drop detection, efficiency and plausibility checks.

/** A tank-level reading in litres at a point in time. */
export interface TankReading {
  at: Date;
  litres: number;
  speedKph: number | null;
}

export type FuelChange = { kind: "refill" | "drop"; litres: number; stationary: boolean };

/** Minimum rise counted as a refill: 8 % of the tank, at least 20 L. */
export function refillThreshold(capacityLitres: number): number {
  return Math.max(20, capacityLitres * 0.08);
}

/** Minimum fall counted as a sudden drop: 5 % of the tank, at least 15 L. */
export function dropThreshold(capacityLitres: number): number {
  return Math.max(15, capacityLitres * 0.05);
}

/**
 * Compare two readings. A large rise within 45 minutes is a refill; a large fall within 20
 * minutes cannot be driving consumption (an HCV burns ~0.4 L/min at most) and is a drop —
 * suspicious, especially when standing still. Small changes are consumption and sensor noise.
 */
export function detectFuelChange(previous: TankReading, next: TankReading, capacityLitres: number): FuelChange | null {
  const minutes = (next.at.getTime() - previous.at.getTime()) / 60_000;
  if (minutes <= 0) return null;
  const delta = next.litres - previous.litres;
  if (delta >= refillThreshold(capacityLitres) && minutes <= 45) return { kind: "refill", litres: round1(delta), stationary: true };
  const plausibleBurn = minutes * 0.5;
  if (-delta >= dropThreshold(capacityLitres) + plausibleBurn && minutes <= 20) {
    return { kind: "drop", litres: round1(-delta), stationary: (next.speedKph ?? 0) < 5 && (previous.speedKph ?? 0) < 5 };
  }
  return null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface Efficiency {
  distanceKm: number;
  litres: number;
  cost: number;
  /** km per litre, null without fuel. */
  kmPerLitre: number | null;
  /** Fuel cost per km, null without distance. */
  costPerKm: number | null;
  litresPerDay: number;
  costPerDay: number;
}

/** Mileage = valid distance / valid fuel; cost per km = fuel cost / valid distance. */
export function efficiency(distanceKm: number, litres: number, cost: number, days: number): Efficiency {
  return {
    distanceKm: round1(distanceKm),
    litres: round1(litres),
    cost: round2(cost),
    kmPerLitre: litres > 0 && distanceKm > 0 ? round2(distanceKm / litres) : null,
    costPerKm: distanceKm > 0 ? round2(cost / distanceKm) : null,
    litresPerDay: days > 0 ? round1(litres / days) : 0,
    costPerDay: days > 0 ? round2(cost / days) : 0,
  };
}

/** Typical diesel mileage by vehicle type (km/l): outside half to double of this is abnormal. */
export const TYPICAL_KM_PER_LITRE: Record<string, number> = {
  lcv: 10,
  icv: 6.5,
  hcv: 4,
  trailer: 3.2,
  container: 3.5,
  tanker: 3.5,
  reefer: 3.5,
  tipper: 3.5,
  car: 14,
  bus: 5,
  other: 5,
};

export function isAbnormalMileage(kmPerLitre: number, vehicleType: string): boolean {
  const typical = TYPICAL_KM_PER_LITRE[vehicleType] ?? 5;
  return kmPerLitre < typical * 0.5 || kmPerLitre > typical * 2;
}

export type FuelFlag = "over_capacity" | "odometer_behind" | "price_unusual" | "odometer_jump";

/** Plausibility checks on a fill that do not block saving; shown to the approver. */
export function fuelTransactionFlags(t: {
  litres: number;
  pricePerLitre: number | null;
  odometerKm: number | null;
  capacityLitres: number | null;
  lastOdometerKm: number | null;
  /** Usual price, e.g. the average of recent approved fills. */
  typicalPrice: number | null;
}): FuelFlag[] {
  const flags: FuelFlag[] = [];
  if (t.capacityLitres && t.litres > t.capacityLitres * 1.05) flags.push("over_capacity");
  if (t.odometerKm !== null && t.lastOdometerKm !== null) {
    if (t.odometerKm < t.lastOdometerKm) flags.push("odometer_behind");
    else if (t.odometerKm - t.lastOdometerKm > 3000) flags.push("odometer_jump");
  }
  if (t.pricePerLitre !== null && t.typicalPrice && Math.abs(t.pricePerLitre - t.typicalPrice) / t.typicalPrice > 0.15) flags.push("price_unusual");
  return flags;
}
