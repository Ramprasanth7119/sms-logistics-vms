/**
 * Lane matching shared by the rate card, the freight check, the board and the Excel import.
 *
 * Place names differ between sheets ("TCR" in the indent and rate card, "PERAMBALUR TCR" or
 * "MRF TCR" in bookings), so a rate's place matches a trip's place when every word of the rate's
 * place appears in the trip's place.
 *
 * Vehicle type: when the trip's type is known, a rate for another type never applies and a rate
 * for its own type beats an untyped one. When it is not known (trucks have no rate-sheet type today,
 * while the client's sheet labels every lane "32ft MA"), every rate on the lane applies, untyped first.
 *
 * Then, in order: the trip's own customer over any customer, the newest rate in force, then the most
 * specific place names. The date comes before place specificity so a new rate replaces an old one,
 * even when the old one was entered under a longer place name.
 */

export interface RateLike {
  origin: string;
  destination: string;
  customerId: string | null;
  effectiveFrom: string;
  vehicleType?: string | null;
}

/** "32 ft MXL", "32FT MXL" and "32 FT  mxl" are the same vehicle type. */
export const vehicleTypeKey = (s: string | null | undefined): string | null => (s ? s.toUpperCase().replace(/[^A-Z0-9]+/g, "") || null : null);


export const placeWords = (s: string): string[] => s.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);

/** Number of matching words (specificity), or 0 when the rate's place is not in the trip's place. */
export function placeScore(ratePlace: string, tripPlace: string): number {
  const rate = placeWords(ratePlace);
  const trip = new Set(placeWords(tripPlace));
  return rate.length && rate.every((w) => trip.has(w)) ? rate.length : 0;
}

export function bestRate<R extends RateLike>(
  rates: R[],
  trip: { origin: string; destination: string; customerId?: string | null; vehicleType?: string | null; on: string },
): R | null {
  const tripType = vehicleTypeKey(trip.vehicleType);
  let best: { rate: R; key: [number, number, string, number] } | null = null;
  for (const r of rates) {
    if (r.effectiveFrom > trip.on) continue;
    if (r.customerId && trip.customerId && r.customerId !== trip.customerId) continue;
    if (r.customerId && !trip.customerId) continue;
    const rateType = vehicleTypeKey(r.vehicleType);
    if (tripType && rateType && rateType !== tripType) continue;
    const o = placeScore(r.origin, trip.origin);
    const d = placeScore(r.destination, trip.destination);
    if (!o || !d) continue;
    // known type: own type 1, untyped 0; unknown type: untyped 1, typed 0
    const typeRank = tripType ? (rateType ? 1 : 0) : rateType ? 0 : 1;
    const key: [number, number, string, number] = [typeRank, r.customerId ? 1 : 0, r.effectiveFrom, o + d];
    if (!best || compareKeys(key, best.key) > 0) best = { rate: r, key };
  }
  return best?.rate ?? null;
}

function compareKeys(a: [number, number, string, number], b: [number, number, string, number]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]! ? 1 : -1;
  return 0;
}

