// Exact decimal strings, as stored in the database ("1234.50"). No floating point: values are
// scaled integers (BigInt). Rounding everywhere is half away from zero, like PostgreSQL numeric
// (the system this was ported from) and like Money.round(). Aggregation sums come back from MongoDB
// as Decimal128 (possibly "1.2E+3"); decOut() turns them into strings.

const TEN = BigInt(10);
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);

type DecimalInput = string | number | { toString(): string };

function pow10(n: number): bigint {
  return TEN ** BigInt(n);
}

/** Parse "12.5", "-3", "1.2E+3" into an integer and a scale. Throws on anything else. */
function parse(value: DecimalInput): { n: bigint; s: number } {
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
  if ((r < ZERO ? -r : r) * TWO >= div) q += n < ZERO ? -ONE : ONE;
  return q;
}

/** A decimal string at a fixed scale ("12" → "12.00"), rounded half away from zero. */
export function fixed(value: DecimalInput, scale = 2): string {
  const { n, s } = parse(value);
  return format(rescale(n, s, scale), scale);
}

/** fixed() that passes null and undefined through as null. */
export function fixedOrNull(value: DecimalInput | null | undefined, scale = 2): string | null {
  return value === null || value === undefined ? null : fixed(value, scale);
}

/** A pipeline result ($sum of $toDecimal → Decimal128, or 0 for an empty group) → decimal string. */
export function decOut(value: unknown, scale = 2): string {
  if (value === null || value === undefined) return fixed("0", scale);
  return fixed(value as DecimalInput, scale);
}

/** Exact sum of decimal strings (nulls count as zero), returned at the largest scale seen. */
export function sumDecimals(values: readonly (DecimalInput | null | undefined)[]): string {
  let scale = 0;
  const parsed = values.filter((v): v is DecimalInput => v !== null && v !== undefined).map(parse);
  for (const p of parsed) scale = Math.max(scale, p.s);
  let total = ZERO;
  for (const p of parsed) total += rescale(p.n, p.s, scale);
  return format(total, scale);
}

/** Exact difference a − b, at the larger scale of the two. */
export function subtractDecimals(a: DecimalInput, b: DecimalInput): string {
  const x = parse(a);
  const y = parse(b);
  const s = Math.max(x.s, y.s);
  return format(rescale(x.n, x.s, s) - rescale(y.n, y.s, s), s);
}

/** Exact product of two decimals, rounded to a scale (litres × price). */
export function multiply(a: DecimalInput, b: DecimalInput, scale: number): string {
  const x = parse(a);
  const y = parse(b);
  return format(rescale(x.n * y.n, x.s + y.s, scale), scale);
}

/** Compare two decimals exactly: -1, 0 or 1. */
export function compareDecimals(a: DecimalInput, b: DecimalInput): -1 | 0 | 1 {
  const x = parse(a);
  const y = parse(b);
  const s = Math.max(x.s, y.s);
  const d = rescale(x.n, x.s, s) - rescale(y.n, y.s, s);
  return d < ZERO ? -1 : d > ZERO ? 1 : 0;
}

/** compareDecimals() under the finance module's older name. */
export const cmpDec = compareDecimals;
export const isPositive = (v: string | null | undefined): boolean => !!v && compareDecimals(v, "0") > 0;
export const isZero = (v: string): boolean => compareDecimals(v, "0") === 0;
