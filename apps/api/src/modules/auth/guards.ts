import { type CanActivate, type ExecutionContext, Inject, Injectable, Logger } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Permission } from "@vms/permissions";
import type { Request } from "express";
import { type AuthContext, requestContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { ENV, type Env } from "../../config/env";
import { AccessService, MFA_REQUIRED_ROLES } from "./access.service";
import {
  ALLOW_WITHOUT_MFA,
  ALLOW_WITHOUT_TENANT,
  AUTHENTICATED_ONLY,
  IS_PUBLIC,
  PLATFORM_ONLY,
  REQUIRED_PERMISSIONS,
} from "./decorators";
import { SessionService } from "./session.service";
import { TokenService } from "./token.service";
import { UserDirectoryService } from "./user-directory.service";

function meta<T>(reflector: Reflector, key: string, ctx: ExecutionContext): T | undefined {
  return reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
}

/**
 * Authenticates every non-public request: verifies the access token, checks the session is still
 * live (revocation is immediate), loads the membership's permissions and vendor scope, and stores
 * the result in the request context for services and row-level security.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly access: AccessService,
    private readonly directory: UserDirectoryService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (meta<boolean>(this.reflector, IS_PUBLIC, ctx)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.header("authorization");
    const match = header?.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1]) throw Errors.unauthenticated();

    const claims = await this.tokens.verifyAccess(match[1]);
    const session = await this.sessions.getState(claims.sid);
    if (!session || session.revoked || session.userId !== claims.sub || new Date(session.expiresAt) <= new Date()) {
      throw Errors.sessionRevoked();
    }
    // The session moved to another tenant (switch in another tab): this token is stale.
    if (session.membershipId !== claims.mid) throw Errors.unauthenticated("Your organization changed. Refresh to continue.");

    const user = await this.directory.getSummary(claims.sub);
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
      permissions: new Set<Permission>(user.isPlatformAdmin ? AccessService.platformPermissions() : []),
    };

    if (claims.mid) {
      const membership = await this.access.getMembershipAccess(claims.mid, user.id);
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
        permissions: new Set<Permission>([...auth.permissions, ...membership.permissions]),
      };
    }
    requestContext.setAuth(auth);

    const privileged = user.isPlatformAdmin || (auth.roleKey !== null && MFA_REQUIRED_ROLES.has(auth.roleKey));
    if (this.env.MFA_ENFORCEMENT && privileged && !user.mfaEnabled && !meta<boolean>(this.reflector, ALLOW_WITHOUT_MFA, ctx)) {
      throw Errors.mfaRequired();
    }
    if (!auth.tenantId && !meta<boolean>(this.reflector, ALLOW_WITHOUT_TENANT, ctx) && !meta<boolean>(this.reflector, PLATFORM_ONLY, ctx)) {
      throw Errors.forbidden("Select an organization to continue.");
    }

    void this.sessions.touch(session.id).catch(() => undefined);
    return true;
  }
}

/**
 * Enforces route permissions. Fails closed: a route without @Public, @Authenticated,
 * @PlatformOnly or @RequirePermissions is denied.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (meta<boolean>(this.reflector, IS_PUBLIC, ctx)) return true;
    const auth = requestContext.get()?.auth;
    if (!auth) throw Errors.unauthenticated();

    const platformOnly = meta<boolean>(this.reflector, PLATFORM_ONLY, ctx);
    const required = meta<Permission[]>(this.reflector, REQUIRED_PERMISSIONS, ctx);
    const authenticatedOnly = meta<boolean>(this.reflector, AUTHENTICATED_ONLY, ctx);

    if (platformOnly && !auth.isPlatformAdmin) throw Errors.forbidden();
    if (required) {
      const missing = required.filter((p) => !auth.permissions.has(p));
      if (missing.length > 0) throw Errors.forbidden();
      return true;
    }
    if (platformOnly || authenticatedOnly) return true;

    this.logger.error(`Route ${ctx.getClass().name}.${ctx.getHandler().name} has no authorization metadata — denied`);
    throw Errors.forbidden();
  }
}
