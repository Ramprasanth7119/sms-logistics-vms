export * from "./catalog";
export * from "./roles";
export * from "./features";

import type { Permission } from "./catalog";

/** True when every required permission is present. */
export function hasAll(granted: ReadonlySet<string> | readonly string[], required: readonly Permission[]): boolean {
  const set = granted instanceof Set ? granted : new Set(granted);
  return required.every((p) => set.has(p));
}

/** True when at least one of the permissions is present. */
export function hasAny(granted: ReadonlySet<string> | readonly string[], anyOf: readonly Permission[]): boolean {
  const set = granted instanceof Set ? granted : new Set(granted);
  return anyOf.some((p) => set.has(p));
}
