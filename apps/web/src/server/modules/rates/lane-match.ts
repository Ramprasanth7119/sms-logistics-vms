/**
 * Lane matching shared by the rate card, the freight check, the board and the Excel import.
 *
 * Place names differ between sheets ("TCR" in the indent and rate card, "PERAMBALUR TCR" or
 * "MRF TCR" in bookings), so a rate's place matches a trip's place when every word of the rate's
 * place appears in the trip's place. The most specific match wins (more matching words), then a
 * rate for the trip's own customer over a rate for any customer, then the newest rate in force.
 */

export interface RateLike {
  origin: string;
  destination: string;
  customerId: string | null;
  effectiveFrom: string;
}

export const placeWords = (s: string): string[] => s.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);

/** Number of matching words (specificity), or 0 when the rate's place is not in the trip's place. */
export function placeScore(ratePlace: string, tripPlace: string): number {
  const rate = placeWords(ratePlace);
  const trip = new Set(placeWords(tripPlace));
  return rate.length && rate.every((w) => trip.has(w)) ? rate.length : 0;
}

export function bestRate<R extends RateLike>(rates: R[], trip: { origin: string; destination: string; customerId?: string | null; on: string }): R | null {
  let best: { rate: R; key: [number, number, string] } | null = null;
  for (const r of rates) {
    if (r.effectiveFrom > trip.on) continue;
    if (r.customerId && trip.customerId && r.customerId !== trip.customerId) continue;
    if (r.customerId && !trip.customerId) continue;
    const o = placeScore(r.origin, trip.origin);
    const d = placeScore(r.destination, trip.destination);
    if (!o || !d) continue;
    const key: [number, number, string] = [o + d, r.customerId ? 1 : 0, r.effectiveFrom];
    if (!best || key[0] > best.key[0] || (key[0] === best.key[0] && (key[1] > best.key[1] || (key[1] === best.key[1] && key[2] > best.key[2])))) best = { rate: r, key };
  }
  return best?.rate ?? null;
}
