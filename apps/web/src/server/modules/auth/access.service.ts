import "server-only";
import { pickClients } from "@/lib/clients";
import { isPermission, narrowPermissions, type Permission, PLATFORM_PERMISSIONS, type ScopeType } from "@vms/permissions";
import { sys } from "@/server/core/mongo";
import { TtlCache } from "./cache";

// Port of apps/api/src/modules/auth/access.service.ts (Redis cache → per-process TTL cache).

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
  /** Customer and desk scope: the membership's customers plus their children (sub-logins such as Apollo DC under Apollo). */
  customerIds: string[];
  externalCustomerIds: string[];
  permissions: Permission[];
  /** The membership's version when this was loaded: every role, status or vendor change raises it. */
  version: number;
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

const cache = new TtlCache<MembershipAccess>("access", ACCESS_CACHE_TTL_SECONDS * 1000);

/**
 * Resolves what a membership may do: role permissions and vendor scope. The cache (per server
 * instance) is checked against the membership's version on every request, one small indexed read,
 * so a role, status, vendor or login-feature change applies on the next request on every instance.
 */
export class AccessService {
  async getMembershipAccess(membershipId: string, userId: string): Promise<MembershipAccess | null> {
    const cached = cache.get(membershipId);
    if (cached && cached.userId === userId) {
      const current = await sys("memberships").findOne({ _id: membershipId }, { projection: { version: 1 } });
      if (current && current.version === cached.version) return cached;
      cache.delete(membershipId);
    }

    const access = await this.loadMembershipAccess(membershipId, userId);
    if (access) cache.set(membershipId, access);
    return access;
  }

  async invalidate(membershipId: string): Promise<void> {
    cache.delete(membershipId);
  }

  /**
   * A customer's parent or status changed: the customer set of client logins may differ without any
   * membership changing. Raise the version of every customer-scoped membership of the tenant (client
   * logins are few) so every instance reloads them on the next request. Call inside the change's tx().
   */
  async refreshCustomerScopes(tenantId: string): Promise<void> {
    await sys("memberships").updateMany({ tenantId, "customerIds.0": { $exists: true } }, { $inc: { version: 1 } });
  }

  /** Active memberships of a user in active tenants, alphabetically by tenant. */
  async listTenantChoices(userId: string): Promise<TenantChoice[]> {
    const memberships = await sys("memberships").find({ userId, status: "active" }).toArray();
    if (memberships.length === 0) return [];
    const tenants = await sys("tenants")
      .find({ _id: { $in: memberships.map((m) => m.tenantId as string) }, status: "active" })
      .toArray();
    // Before a tenant is chosen only system roles are visible (roles_select: tenant_id IS NULL).
    const roles = await sys("roles")
      .find({ _id: { $in: memberships.map((m) => m.roleId as string) }, tenantId: null })
      .toArray();
    const tenantById = new Map(tenants.map((t) => [t._id, t]));
    const roleById = new Map(roles.map((r) => [r._id, r]));
    const choices: TenantChoice[] = [];
    for (const m of memberships) {
      const t = tenantById.get(m.tenantId as string);
      const r = roleById.get(m.roleId as string);
      if (!t || !r) continue;
      choices.push({ membershipId: m._id, tenantId: t._id, name: t.name as string, slug: t.slug as string, roleName: r.name as string });
    }
    return choices.sort((a, b) => a.name.localeCompare(b.name));
  }

  static platformPermissions(): Permission[] {
    return [...PLATFORM_PERMISSIONS];
  }

  /**
   * The customers themselves plus every descendant (parentCustomerId), at most 3 levels, never other
   * tenants'. Only live customers count, the membership's own as well as children: a deleted or
   * inactive customer gives its logins nothing and does not lead on to its children.
   */
  private async expandCustomers(tenantId: string, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const live = { tenantId, deletedAt: null, status: "active" };
    const seeds = await sys("customers").find({ ...live, _id: { $in: ids } }, { projection: { _id: 1 } }).toArray();
    const all = new Set(seeds.map((c) => c._id as string));
    let frontier = [...all];
    for (let depth = 0; depth < 3 && frontier.length; depth++) {
      const kids = await sys("customers")
        .find({ ...live, parentCustomerId: { $in: frontier } }, { projection: { _id: 1 } })
        .toArray();
      frontier = kids.map((k) => k._id as string).filter((id) => !all.has(id));
      for (const id of frontier) all.add(id);
    }
    return [...all].sort();
  }

  /** Of these customers, the ones that are neither a main client (lib/clients.ts) nor under one: the 3PL clients. */
  private async externalOf(tenantId: string, customerIds: string[]): Promise<string[]> {
    if (!customerIds.length) return [];
    const all = await sys("customers").find({ tenantId, deletedAt: null }, { projection: { name: 1 } }).toArray();
    const main = new Set(await this.expandCustomers(tenantId, pickClients(all.map((c) => ({ id: String(c._id), name: String(c.name) }))).map((c) => c.id)));
    return customerIds.filter((id) => !main.has(id));
  }

  private async loadMembershipAccess(membershipId: string, userId: string): Promise<MembershipAccess | null> {
    // Memberships of the user are visible before a tenant is chosen (user_id = app.user_id).
    const m = await sys("memberships").findOne({ _id: membershipId, userId });
    if (!m) return null;
    const [tenant, role] = await Promise.all([
      sys("tenants").findOne({ _id: m.tenantId as string }),
      sys("roles").findOne({ _id: m.roleId as string, tenantId: null }),
    ]);
    if (!tenant || !role) return null;

    const perms = await sys("role_permissions").find({ roleId: role._id }, { projection: { permissionKey: 1 } }).toArray();
    // auth_membership_vendor_ids(): vendor ids of one of the caller's own memberships, sorted.
    const links = await sys("membership_vendors").find({ membershipId }, { projection: { vendorId: 1 } }).toArray();
    const vendorIds = links.map((l) => l.vendorId as string).sort();

    const customerIds = m.scopeType === "customer" || m.scopeType === "desk" ? await this.expandCustomers(m.tenantId as string, (m.customerIds as string[] | undefined) ?? []) : [];

    return {
      membershipId: m._id,
      userId: m.userId as string,
      tenantId: m.tenantId as string,
      tenantName: tenant.name as string,
      tenantSlug: tenant.slug as string,
      tenantStatus: tenant.status as string,
      status: m.status as string,
      roleKey: role.key as string,
      roleName: role.name as string,
      scope: m.scopeType as ScopeType,
      vendorIds,
      customerIds,
      externalCustomerIds: m.scopeType === "desk" ? await this.externalOf(m.tenantId as string, customerIds) : [],
      // Login features only take away from the role (docs/specs/feat-login-features.md).
      permissions: narrowPermissions(perms.map((p) => p.permissionKey as string).filter(isPermission), m.features as string[] | null | undefined),
      version: (m.version as number | undefined) ?? 1,
    };
  }
}

export const accessService = new AccessService();
