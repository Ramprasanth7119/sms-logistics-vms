/** PostgreSQL error helpers (SQLSTATE codes). */
function sqlState(err: unknown): string | undefined {
  let current: unknown = err;
  // Drizzle wraps driver errors; walk the cause chain.
  for (let i = 0; i < 5 && current; i++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export const isUniqueViolation = (err: unknown) => sqlState(err) === "23505";
export const isForeignKeyViolation = (err: unknown) => sqlState(err) === "23503";
/** Row-level security WITH CHECK failure. */
export const isRlsViolation = (err: unknown) => sqlState(err) === "42501";
