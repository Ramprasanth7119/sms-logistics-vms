import "server-only";

// Exact decimal helpers for the MongoDB port. PostgreSQL returned numeric columns at their
// declared scale (numeric(14,2) → "1234.50", numeric(5,2) → "12.00", numeric(12,3) → "1.000");
// documents store the same strings, so inputs are normalised before they are written.
// Aggregation sums come back as Decimal128 (possibly "1.2E+3"), converted with decOut().
// No floating point: values are scaled integers (BigInt).

const TEN = BigInt(10);
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);

/** round(value × 10^scale), half away from zero. Accepts "-12.345", "1.2E+3". */
function toScaled(input: string, scale: number): bigint {
  let s = input.trim();
  let neg = false;
  if (s.startsWith("-") || s.startsWith("+")) {
    neg = s.startsWith("-");
    s = s.slice(1);
  }
  let exp = 0;
  const e = s.search(/e/i);
  if (e >= 0) {
    exp = Number(s.slice(e + 1));
    s = s.slice(0, e);
  }
  const dot = s.indexOf(".");
  const digits = dot >= 0 ? s.slice(0, dot) + s.slice(dot + 1) : s;
  if (!/^\d+$/.test(digits) || !Number.isInteger(exp)) throw new Error(`Invalid decimal: ${input}`);
  const fracLen = (dot >= 0 ? s.length - dot - 1 : 0) - exp;
  const shift = scale - fracLen;
  let n = BigInt(digits);
  if (shift >= 0) n = n * TEN ** BigInt(shift);
  else {
    const d = TEN ** BigInt(-shift);
    const q = n / d;
    n = (n % d) * TWO >= d ? q + ONE : q;
  }
  return neg ? -n : n;
}

function format(n: bigint, scale: number): string {
  const neg = n < ZERO;
  const s = (neg ? -n : n).toString().padStart(scale + 1, "0");
  const out = scale ? `${s.slice(0, -scale)}.${s.slice(-scale)}` : s;
  return neg ? `-${out}` : out;
}

/** A decimal string at a fixed scale ("12" → "12.00"), as the numeric(p, scale) column returned it. */
export function fixed(value: string | number, scale = 2): string {
  return format(toScaled(String(value), scale), scale);
}

/** Nullable variant of fixed(). */
export function fixedOrNull(value: string | number | null | undefined, scale = 2): string | null {
  return value === null || value === undefined ? null : fixed(value, scale);
}

/** A pipeline result ($sum of $toDecimal → Decimal128, or 0 for an empty group) → decimal string. */
export function decOut(value: unknown, scale = 2): string {
  if (value === null || value === undefined) return fixed("0", scale);
  return fixed(typeof value === "number" ? String(value) : String(value as { toString(): string }), scale);
}

/** Exact comparison of decimal strings: -1, 0 or 1. */
export function cmpDec(a: string, b: string): number {
  const d = toScaled(a, 8) - toScaled(b, 8);
  return d > ZERO ? 1 : d < ZERO ? -1 : 0;
}

export const isPositive = (v: string | null | undefined) => !!v && cmpDec(v, "0") > 0;
export const isZero = (v: string) => cmpDec(v, "0") === 0;
