import { Injectable } from "@nestjs/common";
import { memberships, rolePermissions, roles, tenants } from "@vms/db";
import { isPermission, type Permission, PLATFORM_PERMISSIONS, type ScopeType } from "@vms/permissions";
import { and, asc, eq, sql } from "drizzle-orm";
import { DatabaseService } from "../../infra/database/database.service";
import { RedisService } from "../../infra/redis/redis.service";

export interface MembershipAccess {
  membershipId: string;
  userId: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  tenantStatus: string;
  status: string;
  roleKey: string;
  roleName: string;
  scope: ScopeType;
  vendorIds: string[];
  permissions: Permission[];
}

export interface TenantChoice {
  membershipId: string;
  tenantId: string;
  name: string;
  slug: string;
  roleName: string;
}

const ACCESS_CACHE_TTL_SECONDS = 60;
/** Roles that must use MFA when MFA enforcement is on. */
export const MFA_REQUIRED_ROLES = new Set(["tenant_admin", "finance_manager"]);

/**
 * Resolves what a membership may do: role permissions and vendor scope. Cached briefly in Redis
 * and invalidated whenever a membership changes, so role changes apply within seconds.
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  async getMembershipAccess(membershipId: string, userId: string): Promise<MembershipAccess | null> {
    const key = `access:${membershipId}`;
    const cached = await this.redis.getJson<MembershipAccess>(key);
    if (cached && cached.userId === userId) return cached;

    const access = await this.loadMembershipAccess(membershipId, userId);
    if (access) await this.redis.setJson(key, access, ACCESS_CACHE_TTL_SECONDS);
    return access;
  }

  async invalidate(membershipId: string): Promise<void> {
    await this.redis.client.del(`access:${membershipId}`);
  }

  /** Active memberships of a user in active tenants, alphabetically by tenant. */
  async listTenantChoices(userId: string): Promise<TenantChoice[]> {
    return this.db.txAs({ tenantId: null, userId, scope: null, vendorIds: [] }, (tx) =>
      tx
        .select({
          membershipId: memberships.id,
          tenantId: tenants.id,
          name: tenants.name,
          slug: tenants.slug,
          roleName: roles.name,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), eq(tenants.status, "active")))
        .orderBy(asc(tenants.name)),
    );
  }

  static platformPermissions(): Permission[] {
    return [...PLATFORM_PERMISSIONS];
  }

  private async loadMembershipAccess(membershipId: string, userId: string): Promise<MembershipAccess | null> {
    // Memberships of the user are visible through RLS (user_id = app.user_id) before a tenant is chosen.
    return this.db.txAs({ tenantId: null, userId, scope: null, vendorIds: [] }, async (tx) => {
      const rows = await tx
        .select({
          membershipId: memberships.id,
          userId: memberships.userId,
          tenantId: memberships.tenantId,
          tenantName: tenants.name,
          tenantSlug: tenants.slug,
          tenantStatus: tenants.status,
          status: memberships.status,
          roleId: roles.id,
          roleKey: roles.key,
          roleName: roles.name,
          scope: memberships.scopeType,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .innerJoin(roles, eq(roles.id, memberships.roleId))
        .where(and(eq(memberships.id, membershipId), eq(memberships.userId, userId)));
      const row = rows[0];
      if (!row) return null;

      const perms = await tx
        .select({ key: rolePermissions.permissionKey })
        .from(rolePermissions)
        .where(eq(rolePermissions.roleId, row.roleId));
      const vendorResult = await tx.execute<{ ids: string[] | string }>(
        sql`select auth_membership_vendor_ids(${membershipId}::uuid) as ids`,
      );
      const vendorIds = parsePgUuidArray(vendorResult.rows[0]?.ids);

      return {
        membershipId: row.membershipId,
        userId: row.userId,
        tenantId: row.tenantId,
        tenantName: row.tenantName,
        tenantSlug: row.tenantSlug,
        tenantStatus: row.tenantStatus,
        status: row.status,
        roleKey: row.roleKey,
        roleName: row.roleName,
        scope: row.scope as ScopeType,
        vendorIds,
        permissions: perms.map((p) => p.key).filter(isPermission),
      };
    });
  }
}

/** node-postgres returns uuid[] as a JS array, or as the "{a,b}" literal when the type is unknown. */
export function parsePgUuidArray(value: string[] | string | null | undefined): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return value.replace(/^{|}$/g, "").split(",").filter(Boolean);
}
