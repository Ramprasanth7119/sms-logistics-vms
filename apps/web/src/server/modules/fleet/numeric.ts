import "server-only";

/**
 * A decimal input string as PostgreSQL numeric(p, scale) returned it through Drizzle:
 * fixed number of decimals, no leading zeros ("12.5" → "12.50" for scale 2).
 * Inputs are validated by the contracts (decimalString(scale)), so no rounding is needed.
 */
export function numeric<T extends string | null | undefined>(value: T, scale: number): T extends string ? string : T {
  if (value === null || value === undefined) return value as never;
  const s = (value as string).trim();
  const negative = s.startsWith("-");
  const [int = "0", frac = ""] = (negative ? s.slice(1) : s).split(".");
  const i = int.replace(/^0+(?=\d)/, "") || "0";
  const f = scale > 0 ? `.${(frac + "0".repeat(scale)).slice(0, scale)}` : "";
  return `${negative && /[1-9]/.test(i + frac) ? "-" : ""}${i}${f}` as never;
}
