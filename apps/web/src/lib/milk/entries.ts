/**
 * Entries typed by hand on the Milk "Add entries" page: diesel bills, reefer readings and trip
 * odometers. Demo only: they are kept in this browser (decisions.ts useMilkEntries), never sent to
 * the server, and they do not change the generated sample figures on the other pages.
 */
export type EntryKind = "diesel" | "reefer" | "odometer";

interface EntryBase {
  id: string;
  kind: EntryKind;
  vehicleId: string;
  /** When it was typed (ISO). */
  at: string;
  /** Who typed it (the login's name). */
  by: string;
  note?: string;
}

export interface DieselEntry extends EntryBase {
  kind: "diesel";
  litres: number;
  pricePerLitre: number;
  odometerKm: number;
  station: string;
}

export interface ReeferEntry extends EntryBase {
  kind: "reefer";
  /** Reading time (ISO). */
  readAt: string;
  tempC: number;
  loaded: boolean;
}

export interface OdometerEntry extends EntryBase {
  kind: "odometer";
  tripId: string;
  openKm: number;
  closeKm: number;
}

export type MilkEntry = DieselEntry | ReeferEntry | OdometerEntry;
/** An entry as a form makes it, before the id, time and name are added. */
type Stamp = "id" | "at" | "by";
export type NewEntry = Omit<DieselEntry, Stamp> | Omit<ReeferEntry, Stamp> | Omit<OdometerEntry, Stamp>;

export const ENTRY_LABEL: Record<EntryKind, string> = { diesel: "Diesel", reefer: "Reefer reading", odometer: "Trip odometer" };

/** Field name to the problem with it, in plain words. Empty when the entry may be saved. */
export type EntryErrors = Record<string, string>;

const num = (s: string): number | null => {
  const t = s.trim().replace(/,/g, "");
  if (t === "" || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
};

/** Limits that catch typing slips, not business rules. */
export const LIMITS = {
  litres: { min: 1, max: 600 },
  price: { min: 50, max: 200 },
  tempC: { min: -30, max: 40 },
  tripKm: { max: 2_000 },
} as const;

export function checkDiesel(f: { vehicleId: string; litres: string; price: string; odometer: string; station: string }, tankLitres?: number) {
  const errors: EntryErrors = {};
  const litres = num(f.litres);
  const price = num(f.price);
  const odometer = num(f.odometer);
  if (!f.vehicleId) errors.vehicleId = "Choose the vehicle.";
  if (litres === null) errors.litres = "Type the litres as a number.";
  else if (litres < LIMITS.litres.min || litres > LIMITS.litres.max) errors.litres = `Litres must be between ${LIMITS.litres.min} and ${LIMITS.litres.max}.`;
  else if (tankLitres && litres > tankLitres) errors.litres = `More than the tank holds (${tankLitres} L).`;
  if (price === null) errors.price = "Type the price per litre as a number.";
  else if (price < LIMITS.price.min || price > LIMITS.price.max) errors.price = `Price per litre must be between ₹${LIMITS.price.min} and ₹${LIMITS.price.max}.`;
  if (odometer === null) errors.odometer = "Type the odometer reading in km.";
  else if (odometer < 0 || !Number.isInteger(odometer)) errors.odometer = "The odometer is a whole number of km.";
  if (!f.station.trim()) errors.station = "Type the petrol bunk name.";
  return { errors, value: Object.keys(errors).length ? null : { litres: litres!, pricePerLitre: price!, odometerKm: odometer!, station: f.station.trim() } };
}

export function checkReefer(f: { vehicleId: string; readAt: string; tempC: string }, nowMs: number) {
  const errors: EntryErrors = {};
  const tempC = num(f.tempC);
  const readMs = Date.parse(f.readAt);
  if (!f.vehicleId) errors.vehicleId = "Choose the vehicle.";
  if (tempC === null) errors.tempC = "Type the temperature as a number.";
  else if (tempC < LIMITS.tempC.min || tempC > LIMITS.tempC.max) errors.tempC = `Temperature must be between ${LIMITS.tempC.min} and ${LIMITS.tempC.max} °C.`;
  if (!f.readAt || Number.isNaN(readMs)) errors.readAt = "Choose when it was read.";
  else if (readMs > nowMs + 5 * 60_000) errors.readAt = "The reading time is in the future.";
  return { errors, value: Object.keys(errors).length ? null : { tempC: tempC!, readAt: new Date(readMs).toISOString() } };
}

export function checkOdometer(f: { tripId: string; open: string; close: string }) {
  const errors: EntryErrors = {};
  const open = num(f.open);
  const close = num(f.close);
  if (!f.tripId) errors.tripId = "Choose the trip.";
  if (open === null || open < 0 || !Number.isInteger(open)) errors.open = "Type the opening km as a whole number.";
  if (close === null || close < 0 || !Number.isInteger(close)) errors.close = "Type the closing km as a whole number.";
  else if (open !== null && close <= open) errors.close = "Closing km must be more than opening km.";
  else if (open !== null && close - open > LIMITS.tripKm.max) errors.close = `More than ${LIMITS.tripKm.max} km for one trip. Check the readings.`;
  return { errors, value: Object.keys(errors).length ? null : { openKm: open!, closeKm: close! } };
}

/** Newest first. */
export const sortEntries = (entries: MilkEntry[]): MilkEntry[] => [...entries].sort((a, b) => b.at.localeCompare(a.at));

/** A short line for the list: what was typed. */
export function entrySummary(e: MilkEntry): string {
  switch (e.kind) {
    case "diesel":
      return `${e.litres} L at ₹${e.pricePerLitre}/L, odometer ${e.odometerKm.toLocaleString("en-IN")} km, ${e.station}`;
    case "reefer":
      return `${e.tempC} °C, ${e.loaded ? "loaded" : "empty"}`;
    case "odometer":
      return `Trip ${e.tripId}: ${e.openKm.toLocaleString("en-IN")} to ${e.closeKm.toLocaleString("en-IN")} km (${(e.closeKm - e.openKm).toLocaleString("en-IN")} km)`;
  }
}
