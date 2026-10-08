import "server-only";
import { type ScopeType, SYSTEM_ROLES, type SystemRoleKey } from "@vms/permissions";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";

// Copied from apps/api/src/modules/users/grant-policy.ts.

/**
 * Privilege-escalation rules for granting access:
 * 1. A role is assignable only if every one of its permissions is held by the actor.
 * 2. The scope must be one the role allows.
 * 3. A vendor-scoped actor can grant only vendor/self scope, and only for its own vendors.
 */
export function canAssignRole(actor: AuthContext, roleKey: SystemRoleKey): boolean {
  return SYSTEM_ROLES[roleKey].permissions.every((p) => actor.permissions.has(p));
}

export function assertCanGrant(actor: AuthContext, roleKey: SystemRoleKey, scopeType: ScopeType, vendorIds: readonly string[]): void {
  const role = SYSTEM_ROLES[roleKey];
  if (!role.allowedScopes.includes(scopeType)) {
    throw Errors.validation([{ path: "scopeType", message: `${role.name} supports ${role.allowedScopes.join(" or ")} access only` }]);
  }
  if (!canAssignRole(actor, roleKey)) {
    throw Errors.forbidden("You cannot grant a role with more access than your own.");
  }
  if (actor.scope !== "tenant") {
    if (scopeType === "tenant") throw Errors.forbidden("You can only grant access to your own vendors.");
    const own = new Set(actor.vendorIds);
    if (vendorIds.some((v) => !own.has(v))) throw Errors.forbidden("You can only grant access to your own vendors.");
  }
}
