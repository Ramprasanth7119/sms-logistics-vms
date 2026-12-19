import "server-only";
import { type Permission, type ScopeType, SYSTEM_ROLES, type SystemRoleKey } from "@vms/permissions";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";

// Copied from apps/api/src/modules/users/grant-policy.ts.

/**
 * Privilege-escalation rules for granting access:
 * 1. A role is assignable only if every one of its permissions is held by the actor (a permission
 *    over one's own records counts as held when the actor holds the wider one, see SELF_COVERED_BY).
 * 2. The scope must be one the role allows.
 * 3. A vendor-scoped actor can grant only vendor/self scope, and only for its own vendors.
 */
/** Self-only permissions and the wider permission that already covers them (your own advances ⊂ the vendor's advances). */
const SELF_COVERED_BY: Partial<Record<Permission, Permission>> = { "advance.own": "advance.read" };

/** The Department login manages client logins and nothing else, whatever permissions its role holds. */
export const DEPARTMENT_ROLE_KEY = "department_admin";
export const CLIENT_ROLE_KEY = "client_viewer";

export function canAssignRole(actor: AuthContext, roleKey: SystemRoleKey): boolean {
  if (actor.roleKey === DEPARTMENT_ROLE_KEY) return roleKey === CLIENT_ROLE_KEY;
  return SYSTEM_ROLES[roleKey].permissions.every((p) => actor.permissions.has(p) || (!!SELF_COVERED_BY[p] && actor.permissions.has(SELF_COVERED_BY[p]!)));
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
