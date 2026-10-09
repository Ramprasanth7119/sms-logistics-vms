/**
 * Approximate toll for a lane when no toll was recorded: road distance between the two places
 * (straight line × 1.25 for Indian highways) × the NHAI user-fee rate for the vehicle class.
 *
 * Rates: NHAI base rates (National Highways Fee Rules 2008, base year 2007-08) per km —
 * 2-axle truck ₹2.20, 3-axle ₹2.40, multi-axle (4–6 axles) ₹3.45 — revised every April with the
 * wholesale price index, now about 2.05 × base. Plazas are about 60 km apart, and roughly 85 % of
 * a long lane runs on tolled national highway. Check against a plaza's notice: e.g. Krishnagiri
 * (NH 44) charged about ₹455 for a multi-axle single journey in 2024-25.
 * These are estimates for planning and checking, not what FASTag deducted.
 */

export const TOLL_CLASSES = {
  mav: { label: "Multi-axle truck (4–6 axles)", perKm: 3.45 * 2.05 },
  three_axle: { label: "3-axle truck", perKm: 2.4 * 2.05 },
  two_axle: { label: "2-axle truck", perKm: 2.2 * 2.05 },
} as const;
export type TollClass = keyof typeof TOLL_CLASSES;

const ROAD_FACTOR = 1.25;
const TOLLED_SHARE = 0.85;
const PLAZA_SPACING_KM = 60;

/** Approximate locations of the places in the client's sheets (plants, depots, FDCs, ports). */
const PLACES: Record<string, [number, number]> = {
  AKM: [13.08, 79.67],
  ARAKKONAM: [13.08, 79.67],
  ARAKONAM: [13.08, 79.67],
  BANGALORE: [12.97, 77.59],
  BENGALURU: [12.97, 77.59],
  BIDADI: [12.8, 77.39],
  NELAMANGALA: [13.1, 77.39],
  CALICUT: [11.25, 75.78],
  KOZHIKODE: [11.25, 75.78],
  CHENNAI: [13.08, 80.27],
  PUZHAL: [13.16, 80.2],
  TVT: [13.16, 80.3],
  TIRUVOTTIYUR: [13.16, 80.3],
  PERIYAPALAYAM: [13.35, 80.07],
  COCHIN: [9.97, 76.27],
  KOCHI: [9.97, 76.27],
  COIMBATORE: [11.02, 76.96],
  SULUR: [11.02, 77.13],
  GOA: [15.43, 74.13],
  GUNTUR: [16.31, 80.44],
  VIJAYAWADA: [16.51, 80.65],
  NELLORE: [14.44, 79.99],
  VIZAG: [17.69, 83.22],
  VISAKHAPATNAM: [17.69, 83.22],
  HUBLI: [15.36, 75.12],
  HYDERABAD: [17.39, 78.49],
  SHAMSHABAD: [17.25, 78.43],
  MDK: [17.62, 77.95],
  MEDAK: [17.62, 77.95],
  KOTTAYAM: [9.59, 76.52],
  TRIVANDRUM: [8.52, 76.94],
  KRISHNAGIRI: [12.52, 78.21],
  HOSUR: [12.74, 77.83],
  MYSORE: [12.3, 76.64],
  PDY: [11.93, 79.83],
  PONDICHERRY: [11.93, 79.83],
  PUDUCHERRY: [11.93, 79.83],
  PERAMBALUR: [11.23, 78.88],
  TCR: [11.23, 78.88],
  TCC: [11.23, 78.88],
  TRICHY: [10.8, 78.69],
  PERUNDURAI: [11.28, 77.59],
  SALEM: [11.66, 78.15],
  MADURAI: [9.93, 78.12],
  ERODE: [11.34, 77.72],
  VELLORE: [12.92, 79.13],
};

/** The place a sheet name refers to: an exact name, else any known word in it ("PERAMBALUR TCR"). */
export function placeOf(name: string | null): [number, number] | null {
  if (!name) return null;
  const n = name.toUpperCase().replace(/[^A-Z ]/g, " ").trim();
  if (PLACES[n]) return PLACES[n]!;
  for (const word of n.split(/\s+/)) if (PLACES[word]) return PLACES[word]!;
  return null;
}

/** Road km between two places (rounded to 5 km), or null when a place is not known. */
export function roadKm(origin: string | null, destination: string | null): number | null {
  const a = placeOf(origin);
  const b = placeOf(destination);
  if (!a || !b) return null;
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(h)) * ROAD_FACTOR;
  return Math.max(5, Math.round(km / 5) * 5);
}

/** Plazas and toll (₹, one way) for a road distance. */
export function estimateToll(km: number, cls: TollClass = "mav"): { plazas: number; amount: number } {
  const tolledKm = km * TOLLED_SHARE;
  return { plazas: Math.round(tolledKm / PLAZA_SPACING_KM), amount: Math.round((tolledKm * TOLL_CLASSES[cls].perKm) / 10) * 10 };
}
