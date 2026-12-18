/**
 * Fuel cards and FASTag (toll) cards: which vehicle held a card on a day. A statement carries
 * only the card number, so each line is matched to the vehicle through this history.
 */

/** One stretch during which a card was fitted to a vehicle. `to` is exclusive; null = still held. Days are IST `YYYY-MM-DD`. */
export interface CardHolding {
  vehicleId: string;
  from: string;
  to: string | null;
}

/** Card numbers are compared without spaces, dashes or case: "ab 12-34" and "AB1234" are one card. */
export function normalizeCardNumber(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase();
}

/** The holding that covers `day` (from <= day < to), or null. Should two overlap, the later start wins. */
export function holderOnDate(history: readonly CardHolding[], day: string): CardHolding | null {
  let best: CardHolding | null = null;
  for (const h of history) {
    if (h.from > day) continue;
    if (h.to !== null && day >= h.to) continue;
    if (!best || h.from > best.from) best = h;
  }
  return best;
}

/**
 * Why a card could not be tied to a vehicle on a day: `unknown_card` (not in the card list) or
 * `no_holder` (the card exists but no vehicle held it that day). Null when a vehicle is found.
 */
export type CardMatchFlag = "unknown_card" | "no_holder";

export function matchCard(card: { history: readonly CardHolding[] } | null, day: string): { vehicleId: string | null; flag: CardMatchFlag | null } {
  if (!card) return { vehicleId: null, flag: "unknown_card" };
  const h = holderOnDate(card.history, day);
  return h ? { vehicleId: h.vehicleId, flag: null } : { vehicleId: null, flag: "no_holder" };
}
