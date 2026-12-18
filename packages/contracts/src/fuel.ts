import { z } from "zod";
import { cursorPageQuery, isoDateTime, uuid } from "./common";
import { optionalText, versioned } from "./fleet";
import { decimalString } from "./master-data";

export const FUEL_SOURCES = ["manual", "bill", "sensor"] as const;
export const FUEL_STATUSES = ["pending", "approved", "rejected"] as const;
export const PAYMENT_MODES = ["fleet_card", "cash", "card", "upi", "credit"] as const;
export const PAYMENT_MODE_LABELS: Record<(typeof PAYMENT_MODES)[number], string> = { fleet_card: "Fleet card", cash: "Cash", card: "Bank card", upi: "UPI", credit: "Credit (station account)" };
export const FUEL_FLAG_LABELS: Record<string, string> = {
  over_capacity: "More than the tank holds",
  odometer_behind: "Odometer lower than the last fill",
  odometer_jump: "Odometer jumped more than 3,000 km",
  price_unusual: "Price differs from recent fills",
  no_sensor_rise: "Sensor shows no matching rise",
};

export const FUEL_EVENT_TYPES = ["refill", "drop", "refill_without_bill", "bill_without_refill", "abnormal_mileage"] as const;
export const FUEL_EVENT_LABELS: Record<(typeof FUEL_EVENT_TYPES)[number], string> = {
  refill: "Refill detected",
  drop: "Sudden fuel drop",
  refill_without_bill: "Refill without a bill",
  bill_without_refill: "Bill without a refill",
  abnormal_mileage: "Abnormal mileage",
};
export const FUEL_EVENT_STATUSES = ["open", "matched", "explained", "confirmed"] as const;

export const fuelTransactionInput = z.object({
  /** Client-generated id (fills recorded offline). */
  id: uuid.optional(),
  vehicleId: uuid,
  filledAt: isoDateTime,
  litres: decimalString(2),
  pricePerLitre: decimalString(2).nullable().optional(),
  /** Calculated from litres × price when omitted. */
  totalCost: decimalString(2).nullable().optional(),
  fuelType: z.enum(["diesel", "petrol", "cng", "lng", "electric"]).optional(),
  stationName: optionalText(120),
  supplierId: uuid.nullable().optional(),
  odometerKm: decimalString(1).nullable().optional(),
  fullTank: z.boolean().optional(),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  billNumber: optionalText(40),
  source: z.enum(["manual", "bill"]).optional(),
  receiptFileId: uuid.nullable().optional(),
  tripId: uuid.nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  notes: optionalText(500),
  /** Save even though the same truck has a fill of the same litres within 3 hours (a genuinely separate fill). */
  allowDuplicate: z.boolean().optional(),
});
export type FuelTransactionInput = z.infer<typeof fuelTransactionInput>;

export const fuelTransactionUpdate = fuelTransactionInput.omit({ id: true, vehicleId: true, allowDuplicate: true }).partial().extend(versioned);
export type FuelTransactionUpdate = z.infer<typeof fuelTransactionUpdate>;

export const rejectFuelRequest = z.object({ reason: z.string().trim().min(3).max(300), ...versioned });

export const fuelListQuery = cursorPageQuery.extend({
  vehicleId: uuid.optional(),
  vendorId: uuid.optional(),
  driverId: uuid.optional(),
  status: z.enum(FUEL_STATUSES).optional(),
  source: z.enum(FUEL_SOURCES).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  flagged: z.enum(["true", "false"]).optional(),
});

const ref = z.object({ id: uuid, name: z.string() });

export const fuelTransactionItem = z.object({
  id: uuid,
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }),
  vendor: ref,
  driver: ref.nullable(),
  tripId: uuid.nullable(),
  tripCode: z.string().nullable(),
  filledAt: isoDateTime,
  litres: z.string(),
  pricePerLitre: z.string().nullable(),
  totalCost: z.string(),
  fuelType: z.string(),
  stationName: z.string().nullable(),
  odometerKm: z.string().nullable(),
  fullTank: z.boolean(),
  paymentMode: z.enum(PAYMENT_MODES),
  billNumber: z.string().nullable(),
  cardNumber: z.string().nullable().optional(),
  source: z.enum(FUEL_SOURCES),
  receipt: z.object({ id: uuid, fileName: z.string() }).nullable(),
  status: z.enum(FUEL_STATUSES),
  approvedAt: isoDateTime.nullable(),
  rejectReason: z.string().nullable(),
  flags: z.array(z.string()),
  /** Matched to a sensor-detected refill. */
  sensorVerified: z.boolean(),
  notes: z.string().nullable(),
  createdAt: isoDateTime,
  version: z.number().int(),
});
export type FuelTransactionItem = z.infer<typeof fuelTransactionItem>;

export const fuelEventQuery = cursorPageQuery.extend({
  vehicleId: uuid.optional(),
  status: z.enum(FUEL_EVENT_STATUSES).optional(),
  type: z.enum(FUEL_EVENT_TYPES).optional(),
  open: z.enum(["true", "false"]).optional(),
});

export const fuelEventItem = z.object({
  id: uuid,
  type: z.enum(FUEL_EVENT_TYPES),
  vehicle: z.object({ id: uuid, registrationNumber: z.string() }),
  vendor: ref,
  tripId: uuid.nullable(),
  detectedAt: isoDateTime,
  litresBefore: z.string().nullable(),
  litresAfter: z.string().nullable(),
  deltaLitres: z.string().nullable(),
  stationary: z.boolean().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  transactionId: uuid.nullable(),
  status: z.enum(FUEL_EVENT_STATUSES),
  resolution: z.string().nullable(),
  resolvedAt: isoDateTime.nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type FuelEventItem = z.infer<typeof fuelEventItem>;

export const resolveFuelEventRequest = z.object({
  /** explained: a legitimate reason; confirmed: fuel theft / loss confirmed. */
  outcome: z.enum(["explained", "confirmed"]),
  resolution: z.string().trim().min(3).max(500),
});

export const efficiencyQuery = z.object({
  from: isoDateTime,
  to: isoDateTime,
  vendorId: uuid.optional(),
  vehicleId: uuid.optional(),
});

const effMetrics = z.object({
  distanceKm: z.number(),
  litres: z.number(),
  cost: z.number(),
  kmPerLitre: z.number().nullable(),
  costPerKm: z.number().nullable(),
  litresPerDay: z.number(),
  costPerDay: z.number(),
});
export type EfficiencyMetrics = z.infer<typeof effMetrics>;

export const efficiencyResponse = z.object({
  from: isoDateTime,
  to: isoDateTime,
  days: z.number(),
  totals: effMetrics,
  previous: effMetrics,
  openAnomalies: z.number().int(),
  pendingApproval: z.number().int(),
  vehicles: z.array(
    effMetrics.extend({
      vehicle: z.object({ id: uuid, registrationNumber: z.string(), vehicleType: z.string() }),
      vendor: ref,
      trips: z.number().int(),
      abnormal: z.boolean(),
      anomalies: z.number().int(),
    }),
  ),
  drivers: z.array(effMetrics.extend({ driver: ref, vendor: ref, trips: z.number().int() })),
  /** One row per day in the tenant's time zone. */
  trend: z.array(z.object({ date: z.string(), litres: z.number(), cost: z.number(), distanceKm: z.number() })),
});
export type EfficiencyResponse = z.infer<typeof efficiencyResponse>;
