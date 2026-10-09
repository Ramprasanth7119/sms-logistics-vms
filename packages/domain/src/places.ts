/**
 * Pickup and drop places for trip forms, built from the names already in use (as the sheets write
 * them: "TVT", "PERAMBALUR TCR", "SALEM FDC"). Pure functions shared by the server (place list) and
 * the browser (search, duplicate warning).
 */

export interface PlaceOption {
  name: string;
  /** MRF plant code tied to this place by the bookings ("Plant / billing: MRF AKM"). */
  code: string | null;
  /** Other spellings of the same plant ("AKM", "ARAKKONAM", "ARAKONAM"). */
  aliases: string[];
  pickups: number;
  drops: number;
  ref: string | null;
  source: "trips" | "site" | "geofence" | "rate";
}

export interface StopCount {
  name: string;
  kind: "pickup" | "drop";
  n: number;
}

/** Comparison key: case, spaces and punctuation ignored ("Salem  FDC" = "SALEM FDC"). */
export const placeKey = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** Two spellings of one place ("ARAKONAM" / "ARAKKONAM"): a typo or two apart on a long name, never on short codes. */
export function closeSpelling(a: string, b: string): boolean {
  const x = placeKey(a);
  const y = placeKey(b);
  if (x === y) return true;
  if (Math.min(x.length, y.length) < 6) return false;
  return editDistance(x, y) <= (Math.min(x.length, y.length) >= 9 ? 2 : 1);
}

/**
 * The place list. A name gets a plant code when most of its billed loads name that plant and it is
 * the plant's main pickup (or a close spelling of it, or the code itself) — so a supplier pickup
 * billed to a plant ("EXEL RUBBER" for MRF PDY) keeps no code.
 */
export function placeList(
  counts: StopCount[],
  billed: { code: string; pickup: string }[],
  extra: { sites?: { ref: string; name: string }[]; fences?: { ref: string; name: string }[]; rateNames?: string[] } = {},
): PlaceOption[] {
  const byKey = new Map<string, PlaceOption>();
  const add = (name: string, patch: Partial<PlaceOption> = {}) => {
    const clean = name.trim().replace(/\s+/g, " ");
    if (clean.length < 2) return undefined;
    const k = placeKey(clean) + (patch.ref ? `#${patch.ref}` : "");
    const p = byKey.get(k) ?? { name: clean, code: null, aliases: [], pickups: 0, drops: 0, ref: null, source: "trips" as const };
    Object.assign(p, patch);
    byKey.set(k, p);
    return p;
  };
  for (const c of counts) {
    const p = add(c.name);
    if (p) p[c.kind === "pickup" ? "pickups" : "drops"] += c.n;
  }
  for (const n of extra.rateNames ?? []) if (!byKey.has(placeKey(n))) add(n, { source: "rate" });
  for (const s of extra.sites ?? []) add(s.name, { ref: s.ref, source: "site" });
  for (const g of extra.fences ?? []) add(g.name, { ref: g.ref, source: "geofence" });

  // code → pickup name → loads
  const tally = new Map<string, Map<string, number>>();
  for (const b of billed) {
    const code = b.code.trim().toUpperCase();
    if (!/^[A-Z]{2,10}$/.test(code)) continue;
    const m = tally.get(code) ?? new Map<string, number>();
    m.set(placeKey(b.pickup), (m.get(placeKey(b.pickup)) ?? 0) + 1);
    tally.set(code, m);
  }
  const plain = [...byKey.values()].filter((p) => !p.ref);
  for (const [code, names] of tally) {
    const main = [...names].sort((a, b) => b[1] - a[1])[0]?.[0];
    const members = plain.filter((p) => {
      const k = placeKey(p.name);
      if (k === code) return true;
      if (!names.has(k)) return false;
      // its own loads are mostly billed to this plant, and it is the main pickup or a spelling of it
      const mine = names.get(k)!;
      const elsewhere = [...tally].reduce((s, [c, m]) => s + (c === code ? 0 : (m.get(k) ?? 0)), 0);
      return mine >= elsewhere && (k === main || closeSpelling(p.name, main!));
    });
    if (!members.length) continue;
    for (const p of members) {
      p.code = code;
      p.aliases = members.filter((o) => o !== p).map((o) => o.name);
    }
  }
  return [...byKey.values()].sort((a, b) => b.pickups + b.drops - (a.pickups + a.drops) || a.name.localeCompare(b.name));
}

/** Search score for the place picker (0 = no match): exact name or code first, then prefixes, then words. */
export function placeMatch(p: Pick<PlaceOption, "name" | "code" | "aliases">, query: string): number {
  const q = placeKey(query);
  if (!q) return 1;
  const name = placeKey(p.name);
  const code = p.code ? placeKey(p.code) : "";
  if (name === q || code === q) return 5;
  if (name.startsWith(q)) return 4;
  if (code.startsWith(q) || p.aliases.some((a) => placeKey(a).startsWith(q))) return 3;
  const words = p.name.toUpperCase().split(/[^A-Z0-9]+/);
  if (words.some((w) => w.startsWith(q))) return 2;
  if (name.includes(q) || p.aliases.some((a) => placeKey(a).includes(q))) return 1;
  return 0;
}

/**
 * The amount usually paid: the most frequent value (ties go to the most recent), with the range.
 * Used for lane charges taken from earlier trips (trip advance, loading, unloading, freight).
 */
export function typicalAmount(values: { amount: number; at: number }[]): { amount: number; min: number; max: number; count: number } | null {
  const clean = values.filter((v) => Number.isFinite(v.amount) && v.amount > 0);
  if (!clean.length) return null;
  const freq = new Map<number, { n: number; last: number }>();
  for (const v of clean) {
    const k = Math.round(v.amount * 100) / 100;
    const f = freq.get(k) ?? { n: 0, last: 0 };
    freq.set(k, { n: f.n + 1, last: Math.max(f.last, v.at) });
  }
  const [amount] = [...freq].sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last)[0]!;
  const all = clean.map((v) => v.amount);
  return { amount, min: Math.min(...all), max: Math.max(...all), count: clean.length };
}
