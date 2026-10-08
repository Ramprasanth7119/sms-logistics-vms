import "server-only";

// Exact decimal-string helpers for the fuel and maintenance ports. PostgreSQL numeric(p, s)
// columns returned fixed-scale strings ("12345.0", "18.00"); MongoDB stores what we write, so
// values are normalized to the column scale before they are stored. No floating point involved.

const TEN = BigInt(10);
const ZERO = BigInt(0);
const ONE = BigInt(1);

function pow10(n: number): bigint {
  let r = ONE;
  for (let i = 0; i < n; i++) r *= TEN;
  return r;
}

/** Parse "12.5", "-3", "1.2E+3" (Decimal128 output) into an integer and a scale. */
function parse(value: string | number | { toString(): string }): { n: bigint; s: number } {
  const text = String(value).trim();
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m || (!m[2] && !m[3])) throw new Error(`Invalid decimal: "${text}"`);
  const frac = m[3] ?? "";
  let n = BigInt(`${m[2] || "0"}${frac}`);
  let s = frac.length - Number(m[4] ?? 0);
  if (s < 0) {
    n *= pow10(-s);
    s = 0;
  }
  return { n: m[1] === "-" ? -n : n, s };
}

function format(n: bigint, scale: number): string {
  const neg = n < ZERO;
  const digits = (neg ? -n : n).toString().padStart(scale + 1, "0");
  const int = digits.slice(0, digits.length - scale);
  const frac = scale ? `.${digits.slice(digits.length - scale)}` : "";
  return `${neg ? "-" : ""}${int}${frac}`;
}

function rescale(n: bigint, from: number, to: number): bigint {
  if (from <= to) return n * pow10(to - from);
  const div = pow10(from - to);
  let q = n / div;
  const r = n % div;
  // half-up (away from zero), like numeric rounding in PostgreSQL
  if ((r < ZERO ? -r : r) * BigInt(2) >= div) q += n < ZERO ? -ONE : ONE;
  return q;
}

/** A decimal string at a fixed scale, rounded half-up (what numeric(p, scale) stores). */
export function fixed(value: string | number | { toString(): string }, scale: number): string {
  const { n, s } = parse(value);
  return format(rescale(n, s, scale), scale);
}

/** fixed() that passes null/undefined through as null. */
export function fixedOrNull(value: string | number | { toString(): string } | null | undefined, scale: number): string | null {
  return value === null || value === undefined ? null : fixed(value, scale);
}

/** Exact sum of decimal strings (nulls count as zero), returned at the largest scale seen. */
export function sumDecimals(values: (string | number | { toString(): string } | null | undefined)[]): string {
  let scale = 0;
  const parsed = values.filter((v) => v !== null && v !== undefined).map((v) => parse(v!));
  for (const p of parsed) scale = Math.max(scale, p.s);
  let total = ZERO;
  for (const p of parsed) total += rescale(p.n, p.s, scale);
  return format(total, scale);
}

/** Exact product of two decimals, rounded half-up to a scale (litres × price). */
export function multiply(a: string, b: string, scale: number): string {
  const x = parse(a);
  const y = parse(b);
  return format(rescale(x.n * y.n, x.s + y.s, scale), scale);
}

/** Compare two decimals exactly. */
export function compareDecimals(a: string, b: string): -1 | 0 | 1 {
  const x = parse(a);
  const y = parse(b);
  const s = Math.max(x.s, y.s);
  const d = rescale(x.n, x.s, s) - rescale(y.n, y.s, s);
  return d < ZERO ? -1 : d > ZERO ? 1 : 0;
}
