import "server-only";
import { mfaEnforced } from "./mfa-policy";
import type { Permission } from "@vms/permissions";
import { type AuthContext, requestContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { type AuthGuard, setAuthGuard } from "@/server/core/router";
import { AccessService, accessService, MFA_REQUIRED_ROLES } from "./access.service";
import { ensureCatalog } from "./catalog";
import { deskMayCall } from "./desk-routes";
import { sessionService } from "./session.service";
import { tokenService } from "./token.service";
import { userDirectoryService } from "./user-directory.service";

// Port of apps/api/src/modules/auth/guards.ts. The router (core/router.ts) skips this guard for
// access "public" and enforces "platform" / { permissions } afterwards (the old PermissionsGuard).

/**
 * Authenticates every non-public request: verifies the access token, checks the session is still
 * live (revocation is immediate), loads the membership's permissions and vendor scope, and stores
 * the result in the request context for services and row-level security.
 */
export const authGuard: AuthGuard = async (bearer, route) => {
  if (!bearer) throw Errors.unauthenticated();
  await ensureCatalog();

  const claims = await tokenService.verifyAccess(bearer);
  const session = await sessionService.getState(claims.sid);
  if (!session || session.revoked || session.userId !== claims.sub || new Date(session.expiresAt) <= new Date()) {
    throw Errors.sessionRevoked();
  }
  // The session moved to another tenant (switch in another tab): this token is stale.
  if (session.membershipId !== claims.mid) throw Errors.unauthenticated("Your organization changed. Refresh to continue.");

  const user = await userDirectoryService.getSummary(claims.sub);
  if (!user || user.status !== "active") throw Errors.sessionRevoked();

  let auth: AuthContext = {
    userId: user.id,
    userName: user.name,
    sessionId: session.id,
    isPlatformAdmin: user.isPlatformAdmin,
    mfaVerified: session.mfaVerified,
    tenantId: null,
    membershipId: null,
    roleKey: null,
    scope: null,
    vendorIds: [],
    customerIds: [],
    permissions: new Set<Permission>(user.isPlatformAdmin ? AccessService.platformPermissions() : []),
  };

  if (claims.mid) {
    const membership = await accessService.getMembershipAccess(claims.mid, user.id);
    if (!membership || membership.status !== "active" || membership.tenantStatus !== "active") {
      throw Errors.unauthenticated("Your access to this organization changed. Refresh to continue.");
    }
    auth = {
      ...auth,
      tenantId: membership.tenantId,
      membershipId: membership.membershipId,
      roleKey: membership.roleKey,
      scope: membership.scope,
      vendorIds: membership.vendorIds,
      customerIds: membership.customerIds,
      externalCustomerIds: membership.externalCustomerIds,
      permissions: new Set<Permission>([...auth.permissions, ...membership.permissions]),
    };
  }
  requestContext.setAuth(auth);

  // A client login (customer scope) reaches only routes that name a permission it holds, plus its own
  // account routes. Anything merely "authenticated" (search, overview, sync, notifications) is refused.
  if (auth.scope === "customer" && route.access === "authenticated" && !route.path.startsWith("/auth/")) {
    throw Errors.forbidden();
  }

  // A Trip Desk login reaches only the routes on its list (and its own account routes): every other
  // route is refused whatever permission it asks for, also routes open to any signed-in user.
  if (auth.scope === "desk" && !route.path.startsWith("/auth/") && !deskMayCall(route.method, route.path)) {
    throw Errors.forbidden();
  }

  // Two-factor applies to every session of a user who has it, not only to new sign-ins.
  // (allowWithoutMfa is for setting two-factor up; it does not let such a session change the password.)
  if (user.mfaEnabled && !session.mfaVerified) throw Errors.sessionRevoked();

  const privileged = user.isPlatformAdmin || (auth.roleKey !== null && MFA_REQUIRED_ROLES.has(auth.roleKey));
  if (mfaEnforced() && privileged && !user.mfaEnabled && !route.allowWithoutMfa) {
    throw Errors.mfaRequired();
  }
  if (!auth.tenantId && !route.allowWithoutTenant && route.access !== "platform") {
    throw Errors.forbidden("Select an organization to continue.");
  }

  void sessionService.touch(session.id).catch(() => undefined);
  return auth;
};

setAuthGuard(authGuard);
