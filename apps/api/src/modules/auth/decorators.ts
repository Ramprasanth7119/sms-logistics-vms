import { createParamDecorator, type ExecutionContext, SetMetadata } from "@nestjs/common";
import type { Permission } from "@vms/permissions";
import { type AuthContext, requestContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";

export const IS_PUBLIC = "vms:public";
export const AUTHENTICATED_ONLY = "vms:authenticated";
export const REQUIRED_PERMISSIONS = "vms:permissions";
export const PLATFORM_ONLY = "vms:platform";
export const ALLOW_WITHOUT_MFA = "vms:allow-without-mfa";
export const ALLOW_WITHOUT_TENANT = "vms:allow-without-tenant";

/** No authentication. Use only for sign-in flows and health checks. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Any signed-in user (no specific permission), e.g. /auth/me. */
export const Authenticated = () => SetMetadata(AUTHENTICATED_ONLY, true);

/** Every listed permission is required in the caller's active tenant. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

/** Platform administrators only. */
export const PlatformOnly = () => SetMetadata(PLATFORM_ONLY, true);

/** Reachable while the user still has to enroll in MFA (MFA setup, sign-out, profile). */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA, true);

/** Reachable without an active tenant (platform admins without memberships). */
export const AllowWithoutTenant = () => SetMetadata(ALLOW_WITHOUT_TENANT, true);

/** The authenticated caller. */
export const CurrentAuth = createParamDecorator((_data: unknown, _ctx: ExecutionContext): AuthContext => {
  const auth = requestContext.get()?.auth;
  if (!auth) throw Errors.unauthenticated();
  return auth;
});
