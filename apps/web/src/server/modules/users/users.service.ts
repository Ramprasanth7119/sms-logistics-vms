import "server-only";
import type { CreateUserRequest, ListUsersQuery, Page, UpdateMembershipRequest, UserListItem } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import { type FeatureKey, FEATURES, featuresOfRole, type ScopeType, SYSTEM_ROLES, type SystemRoleKey } from "@vms/permissions";
import type { Document, Filter } from "mongodb";
import type { Doc } from "@/server/core/mongo";
import { findClient, mainClientLabel } from "@/lib/clients";
import { auditService } from "@/server/core/audit";
import { type AuthContext, currentAuth } from "@/server/core/context";
import { AppError, Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, isUniqueViolation, lockFor, sys, tx } from "@/server/core/mongo";
import { likeRegex } from "@/server/core/query";
import { accessService } from "@/server/modules/auth/access.service";
import { authService } from "@/server/modules/auth/auth.service";
import { ensureCatalog } from "@/server/modules/auth/catalog";
import { EMAIL_COLLATION, type UserRow, userDirectoryService } from "@/server/modules/auth/user-directory.service";
import { customersService } from "@/server/modules/master-data/customers.service";
import { assertCanGrant, canAssignRole, DEPARTMENT_ROLE_KEY, DESK_ROLE_KEY } from "./grant-policy";

/** Client and Trip Desk logins hold chosen clients and no vendors. */
const hasClients = (scope: string) => scope === "customer" || scope === "desk";
const noVendors = (scope: string) => scope === "tenant" || hasClients(scope);

const featureRefused = (message: string) => new AppError(400, "validation_failed", "Validation failed", message, [{ path: "features", message }]);

/**
 * The ticks to store for a login of this role (docs/specs/feat-login-features.md): null is the whole
 * role; otherwise only the ticked features the role actually has, and at least one.
 */
function loginFeatures(roleKey: SystemRoleKey, features: readonly string[] | null): FeatureKey[] | null {
  if (!features) return null;
  if (roleKey === "tenant_admin") throw featureRefused("Admin logins always have every feature");
  const kept = featuresOfRole(SYSTEM_ROLES[roleKey].permissions).filter((f) => features.includes(f));
  if (kept.length === 0) throw featureRefused("Tick at least one feature");
  return kept;
}

/**
 * A granter whose own ticks were reduced cannot give a login a feature that was taken from them
 * (the Operations Head creates Trip Desk logins). `features` null is the whole role.
 */
function assertOwnFeatures(actor: AuthContext, roleKey: SystemRoleKey, features: readonly FeatureKey[] | null): void {
  const own = actor.roleKey ? SYSTEM_ROLES[actor.roleKey as SystemRoleKey]?.permissions : undefined;
  if (!own) return;
  const removed = new Set(featuresOfRole(own.filter((p) => !actor.permissions.has(p))));
  const over = (features ?? featuresOfRole(SYSTEM_ROLES[roleKey].permissions)).filter((f) => removed.has(f));
  if (over.length) throw featureRefused(`Your own login does not have: ${FEATURES.filter((f) => over.includes(f.key)).map((f) => f.label).join(", ")}. Untick it here.`);
}

// Port of apps/api/src/modules/users/users.service.ts.

type MembershipRow = {
  membershipId: string;
  userId: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: string;
  roleKey: string;
  roleName: string;
  scopeType: string;
  mfaEnabled: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  version: number;
  customerIds?: string[];
  features?: FeatureKey[] | null;
};

/**
 * Users of the current tenant, managed through memberships. Visibility follows the old
 * memberships RLS policy: tenant-wide callers see every membership of the tenant; vendor-scoped
 * callers see memberships linked to one of their vendors (and their own).
 */
export class UsersService {
  async list(query: ListUsersQuery): Promise<Page<UserListItem>> {
    return tx(async () => {
      const match: Filter<Doc> = {};
      if (query.status) match.status = query.status;
      if (query.cursor) match._id = { $lt: query.cursor };
      const joined: Filter<Doc> = {};
      if (query.roleKey) joined["r.key"] = query.roleKey;
      if (query.search) {
        const term = likeRegex(query.search);
        joined.$or = [{ "u.name": term }, { "u.email": term }, { "u.phone": term }];
      }
      const rows = await this.baseQuery(match, joined, query.limit + 1);
      const page = rows.slice(0, query.limit);
      return {
        items: await this.withVendors(page),
        nextCursor: rows.length > query.limit ? page[page.length - 1]!.membershipId : null,
      };
    });
  }

  async get(membershipId: string): Promise<UserListItem> {
    return tx(async () => {
      const row = (await this.baseQuery({ _id: membershipId }))[0];
      if (!row) throw Errors.notFound("User");
      return (await this.withVendors([row]))[0]!;
    });
  }

  async create(actor: AuthContext, input: CreateUserRequest): Promise<UserListItem> {
    assertCanGrant(actor, input.roleKey, input.scopeType, input.vendorIds);
    const features = loginFeatures(input.roleKey, input.features);
    assertOwnFeatures(actor, input.roleKey, features);
    await ensureCatalog();
    const tenantId = actor.tenantId!;

    const outcome = await tx(async () => {
      await this.assertVendorsVisible(input.vendorIds);
      await this.assertCustomersExist(input.customerIds);
      const added = input.scopeType === "desk" ? await this.clientsByName(actor, input.newClients) : [];
      const customerIds = hasClients(input.scopeType) ? [...new Set([...input.customerIds, ...added])] : [];
      const roleId = await this.systemRoleId(input.roleKey);

      const byEmail = input.email ? ((await sys("users").findOne({ email: input.email }, { collation: EMAIL_COLLATION })) as UserRow | null) : null;
      const byPhone = input.phone ? ((await sys("users").findOne({ phone: input.phone })) as UserRow | null) : null;
      // Email and phone of two different people: the invitation goes to the email's owner, and the
      // clash is recorded for the administrator instead of telling the caller who owns what.
      const clash = !!(byEmail && byPhone && byEmail._id !== byPhone._id);
      if ((byEmail || byPhone) && actor.roleKey === DEPARTMENT_ROLE_KEY) await this.assertNewLoginOnly(roleId, tenantId, [byEmail, byPhone]);
      let user = byEmail ?? byPhone;
      let createdUser = false;
      if (!user) {
        const id = uuidv7();
        await sys("users").insertOne({ id, name: input.name, email: input.email ?? null, phone: input.phone ?? null });
        user = (await sys("users").findOne({ _id: id })) as UserRow;
        createdUser = true;
      }

      // Someone who already belongs to another organization is never shown to this one: they get
      // an invitation to accept from their own inbox, and the list shows what this caller typed.
      const elsewhere = !createdUser && (clash || (await sys("memberships").countDocuments({ userId: user._id, tenantId: { $ne: tenantId } }, { limit: 1 })) > 0);
      // Email users without a password must accept an invitation; phone users sign in with OTP.
      const status = user.email && (elsewhere || !user.passwordHash) ? "invited" : "active";
      const membershipId = uuidv7();
      try {
        await col("memberships").insertOne({
          id: membershipId,
          tenantId,
          userId: user._id,
          roleId,
          scopeType: input.scopeType,
          status,
          vendorIds: [...input.vendorIds],
          customerIds,
          features,
          ...(elsewhere ? { invitee: { name: input.name, email: input.email ?? null, phone: input.phone ?? null } } : {}),
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("This person already has access to this organization.");
        throw err;
      }
      if (input.vendorIds.length) {
        await col("membership_vendors").insertMany(
          input.vendorIds.map((vendorId) => ({ _id: `${membershipId}:${vendorId}`, tenantId, membershipId, vendorId })),
        );
      }

      const shown = elsewhere ? { name: input.name, email: input.email ?? null, phone: input.phone ?? null } : { name: user.name, email: user.email, phone: user.phone };
      const after = { userId: user._id, ...shown, roleKey: input.roleKey, scopeType: input.scopeType, vendorIds: input.vendorIds, customerIds, features, status };
      await auditService.record({ action: "membership.created", entityType: "membership", entityId: membershipId, after: { ...after, createdUser } });
      if (clash) {
        await auditService.record({ action: "membership.invite_conflict", entityType: "membership", entityId: membershipId, after: { email: input.email ?? null, phone: input.phone ?? null } });
      }
      await eventsService.emit({
        type: status === "invited" ? "user.invited" : "membership.created",
        aggregateType: "membership",
        aggregateId: membershipId,
        vendorId: input.vendorIds[0] ?? null,
        payload: { membershipId, userId: user._id, roleKey: input.roleKey, scopeType: input.scopeType, vendorIds: input.vendorIds },
      });
      const tenant = await sys("tenants").findOne({ _id: tenantId }, { projection: { name: 1 } });
      return { membershipId, user, status, tenantName: (tenant?.name as string | undefined) ?? "your organization" };
    });

    if (outcome.status === "invited" && outcome.user.email) {
      await authService.sendInvite(outcome.user._id, outcome.user.email, outcome.user.name, outcome.tenantName, outcome.membershipId);
    }
    return this.get(outcome.membershipId);
  }

  async update(actor: AuthContext, membershipId: string, input: UpdateMembershipRequest): Promise<UserListItem> {
    await ensureCatalog();
    const result = await tx(async () => {
      if (actor.roleKey === DEPARTMENT_ROLE_KEY && membershipId === actor.membershipId) throw Errors.forbidden("You cannot change your own access.");
      const current = (await this.baseQuery({ _id: membershipId }))[0];
      if (!current) throw Errors.notFound("User");
      if (current.userId === actor.userId) throw Errors.forbidden("You cannot change your own access.");
      if (current.version !== input.version) throw Errors.versionConflict();
      if (!canAssignRole(actor, current.roleKey as SystemRoleKey)) {
        throw Errors.forbidden("You cannot change the access of someone with more access than you.");
      }

      // Scoped like the old RLS: a vendor admin sees (and replaces) only links to its own vendors.
      const currentVendors = (await col("membership_vendors").find({ membershipId }, { projection: { vendorId: 1 } }).toArray()).map(
        (r) => r.vendorId as string,
      );

      const roleKey = (input.roleKey ?? current.roleKey) as SystemRoleKey;
      const scopeType = (input.scopeType ?? current.scopeType) as ScopeType;
      const vendorIds = noVendors(scopeType) ? [] : (input.vendorIds ?? currentVendors);
      const newClients = scopeType === "desk" ? (input.newClients ?? []) : [];
      let customerIds = hasClients(scopeType) ? [...new Set(input.customerIds ?? current.customerIds ?? [])] : [];
      if (hasClients(scopeType) && customerIds.length + newClients.length === 0) {
        throw Errors.validation([{ path: "customerIds", message: "Select at least one client" }]);
      }
      if (!noVendors(scopeType) && vendorIds.length === 0) {
        throw Errors.validation([{ path: "vendorIds", message: "Select at least one vendor" }]);
      }
      if (scopeType === "self" && vendorIds.length !== 1) {
        throw Errors.validation([{ path: "vendorIds", message: "A driver belongs to exactly one vendor" }]);
      }
      const accessChanged = input.roleKey !== undefined || input.scopeType !== undefined || input.vendorIds !== undefined || input.customerIds !== undefined || newClients.length > 0;
      if (accessChanged) {
        assertCanGrant(actor, roleKey, scopeType, vendorIds);
        await this.assertVendorsVisible(vendorIds);
        await this.assertCustomersExist(customerIds);
        customerIds = [...new Set([...customerIds, ...(await this.clientsByName(actor, newClients))])];
      }

      const nextStatus = input.status ?? (current.status === "invited" ? "invited" : current.status);
      const losesAdmin = current.roleKey === "tenant_admin" && current.status === "active" && (roleKey !== "tenant_admin" || nextStatus !== "active");
      if (losesAdmin) await this.assertAnotherAdmin(membershipId);

      // Ticks are checked again when they or the role change; an Admin login never keeps any.
      const storedFeatures = current.features ?? null;
      let features = storedFeatures;
      if (input.features !== undefined) features = loginFeatures(roleKey, input.features);
      else if (roleKey !== current.roleKey) features = roleKey === "tenant_admin" ? null : loginFeatures(roleKey, storedFeatures);
      if (input.features !== undefined || roleKey !== current.roleKey) assertOwnFeatures(actor, roleKey, features);

      const roleId = await this.systemRoleId(roleKey);
      await sys("memberships").updateOne(
        { _id: membershipId, tenantId: actor.tenantId!, version: input.version },
        { $set: { roleId, scopeType, status: nextStatus, updatedBy: actor.userId, features, ...(accessChanged ? { customerIds } : {}) }, $inc: { version: 1 } },
      );
      if (accessChanged) {
        await col("membership_vendors").deleteMany({ membershipId });
        if (vendorIds.length) {
          await col("membership_vendors").insertMany(
            vendorIds.map((vendorId) => ({ _id: `${membershipId}:${vendorId}`, tenantId: actor.tenantId!, membershipId, vendorId })),
          );
        }
        await this.syncMembershipVendorIds(membershipId);
      }

      const before = { roleKey: current.roleKey, scopeType: current.scopeType, vendorIds: currentVendors, customerIds: current.customerIds ?? [], features: storedFeatures, status: current.status };
      const after = { roleKey, scopeType, vendorIds, customerIds, features, status: nextStatus };
      await auditService.record({ action: "membership.updated", entityType: "membership", entityId: membershipId, before, after });
      await eventsService.emit({
        type: "membership.updated",
        aggregateType: "membership",
        aggregateId: membershipId,
        vendorId: vendorIds[0] ?? null,
        payload: { membershipId, userId: current.userId, before, after },
      });
      return current.userId;
    });

    await accessService.invalidate(membershipId);
    await userDirectoryService.invalidate(result);
    return this.get(membershipId);
  }

  async resendInvite(membershipId: string): Promise<void> {
    const target = await tx(async () => {
      const row = (await this.baseQuery({ _id: membershipId }))[0];
      if (!row) throw Errors.notFound("User");
      this.assertCanInvite(row);
      if (row.status !== "invited" || !row.email) throw Errors.conflict("Only pending invitations can be resent.");
      // The mail goes to the account's own address and greets them by their own name.
      const user = (await sys("users").findOne({ _id: row.userId }, { projection: { email: 1, name: 1 } })) as UserRow | null;
      if (!user?.email) throw Errors.conflict("Only pending invitations can be resent.");
      const tenant = await sys("tenants").findOne({ _id: currentAuth().tenantId! }, { projection: { name: 1 } });
      await auditService.record({ action: "membership.invite_resent", entityType: "membership", entityId: membershipId });
      return { ...row, email: user.email, name: user.name, tenantName: (tenant?.name as string | undefined) ?? "your organization" };
    });
    await authService.sendInvite(target.userId, target.email, target.name, target.tenantName, membershipId);
  }

  /** A set-password link for a pending invitation (the administrator passes it on; audited). */
  async inviteLink(membershipId: string): Promise<{ url: string; expiresAt: string }> {
    const target = await tx(async () => {
      const row = (await this.baseQuery({ _id: membershipId }))[0];
      if (!row) throw Errors.notFound("User");
      this.assertCanInvite(row);
      if (row.status !== "invited" || !row.email) throw Errors.conflict("Only pending invitations have a set-password link.");
      // A link sets the account's password, so it is only minted for an account this organization
      // alone holds; anyone who also belongs to another one accepts from their own inbox.
      const elsewhere = await sys("memberships").countDocuments({ userId: row.userId, tenantId: { $ne: currentAuth().tenantId } }, { limit: 1 });
      if (elsewhere) throw Errors.forbidden("This person also belongs to another organization. Resend the invitation; they accept it from their own email.");
      await auditService.record({ action: "membership.invite_link_created", entityType: "membership", entityId: membershipId });
      return row;
    });
    return authService.inviteLink(target.userId, membershipId);
  }

  /**
   * The Operations Head sees Trip Desk logins only, so an email or phone that already has an account
   * is refused with one message whoever owns it (staff here, another organization, a driver): it
   * must not learn that a staff account exists, nor attach one and read its details back. Only a
   * person who already has that login here gets the usual "already has access" answer.
   */
  private async assertNewLoginOnly(roleId: string, tenantId: string, users: (UserRow | null)[]): Promise<void> {
    const ids = [...new Set(users.filter((u): u is UserRow => !!u).map((u) => u._id))];
    const sameRole = await sys("memberships").countDocuments({ tenantId, userId: { $in: ids }, roleId });
    if (sameRole > 0) throw Errors.conflict("This person already has access to this organization.");
    throw Errors.conflict("This email or phone number cannot be used for a new login. Use a different one.");
  }

  /** Inviting someone is granting their role: nobody can invite a role above their own. */
  private assertCanInvite(row: MembershipRow): void {
    if (!canAssignRole(currentAuth(), row.roleKey as SystemRoleKey)) {
      throw Errors.forbidden("You cannot invite someone with more access than you.");
    }
  }

  // ── internals ──

  /**
   * The memberships the caller may see in its tenant (memberships_select). The old policy also
   * matched the caller's own memberships in *other* tenants; those are not listed here.
   */
  private async visibility(): Promise<Filter<Doc>> {
    const auth = currentAuth();
    const tenantId = auth.tenantId!;
    // The Operations Head sees Trip Desk logins only, never any other user.
    if (auth.roleKey === DEPARTMENT_ROLE_KEY) {
      const desk = await sys("roles").findOne({ key: DESK_ROLE_KEY, tenantId: null }, { projection: { _id: 1 } });
      return { tenantId, roleId: desk?._id ?? "none" };
    }
    if (auth.scope === "tenant") return { tenantId };
    // membership_vendors is scoped to the caller's vendors (app_vendor_visible).
    const ids = await col("membership_vendors").distinct("membershipId", {});
    return { tenantId, $or: [{ userId: auth.userId }, { _id: { $in: ids } }] };
  }

  /** memberships ⋈ users ⋈ roles, as the old baseQuery(). */
  private async baseQuery(match: Filter<Doc>, joined: Filter<Doc> = {}, limit?: number): Promise<MembershipRow[]> {
    const auth = currentAuth();
    const masked = { $and: [{ $eq: ["$status", "invited"] }, { $eq: [{ $type: "$invitee" }, "object"] }] };
    const pipeline: Document[] = [
      { $match: { $and: [await this.visibility(), match] } },
      { $lookup: { from: "users", localField: "userId", foreignField: "_id", as: "u" } },
      { $unwind: "$u" },
      { $lookup: { from: "roles", localField: "roleId", foreignField: "_id", as: "r" } },
      { $unwind: "$r" },
      { $match: { "r.tenantId": { $in: [null, auth.tenantId] }, ...joined } },
      { $sort: { _id: -1 } },
      ...(limit ? [{ $limit: limit }] : []),
      {
        $project: {
          _id: 0,
          membershipId: "$_id",
          userId: "$u._id",
          // An invitation to someone who belongs elsewhere shows what the inviter typed until accepted.
          name: { $cond: [masked, "$invitee.name", "$u.name"] },
          email: { $cond: [masked, "$invitee.email", "$u.email"] },
          phone: { $cond: [masked, "$invitee.phone", "$u.phone"] },
          status: "$status",
          roleKey: "$r.key",
          roleName: "$r.name",
          scopeType: "$scopeType",
          mfaEnabled: { $cond: [masked, false, "$u.mfaEnabled"] },
          lastLoginAt: { $cond: [masked, null, "$u.lastLoginAt"] },
          createdAt: "$createdAt",
          version: "$version",
          customerIds: "$customerIds",
          features: "$features",
        },
      },
    ];
    return sys("memberships").aggregate<MembershipRow>(pipeline);
  }

  private async withVendors(rows: MembershipRow[]): Promise<UserListItem[]> {
    if (rows.length === 0) return [];
    const links = await col("membership_vendors")
      .find({ membershipId: { $in: rows.map((r) => r.membershipId) } })
      .toArray();
    const vendors = links.length
      ? await col("vendors")
          .find({ _id: { $in: [...new Set(links.map((l) => l.vendorId as string))] } }, { projection: { name: 1 } })
          .toArray()
      : [];
    const vendorName = new Map(vendors.map((v) => [v._id, v.name as string]));
    const wantedCustomers = [...new Set(rows.flatMap((r) => r.customerIds ?? []))];
    const customers = wantedCustomers.length ? await col("customers").find({ _id: { $in: wantedCustomers } }, { projection: { name: 1 } }).toArray() : [];
    const customerName = new Map(customers.map((c) => [c._id, c.name as string]));
    return rows.map((r) => ({
      membershipId: r.membershipId,
      userId: r.userId,
      name: r.name,
      email: r.email ?? null,
      phone: r.phone ?? null,
      status: r.status as UserListItem["status"],
      role: { key: r.roleKey, name: r.roleName },
      scopeType: r.scopeType as ScopeType,
      vendors: links
        .filter((l) => l.membershipId === r.membershipId && vendorName.has(l.vendorId as string))
        .map((l) => ({ id: l.vendorId as string, name: vendorName.get(l.vendorId as string)! })),
      customers: (r.customerIds ?? []).filter((id) => customerName.has(id)).map((id) => ({ id, name: customerName.get(id)! })),
      features: r.features ?? null,
      mfaEnabled: !!r.mfaEnabled,
      lastLoginAt: r.lastLoginAt ? new Date(r.lastLoginAt).toISOString() : null,
      createdAt: new Date(r.createdAt).toISOString(),
      version: r.version,
    }));
  }

  /** Keep the membership's `vendorIds` copy (used by the memberships policy) equal to all of its links. */
  private async syncMembershipVendorIds(membershipId: string): Promise<void> {
    const all = (await sys("membership_vendors").distinct("vendorId", { membershipId })) as string[];
    await sys("memberships").updateOne({ _id: membershipId }, { $set: { vendorIds: all.sort() } });
  }

  private async assertVendorsVisible(vendorIds: readonly string[]): Promise<void> {
    if (vendorIds.length === 0) return;
    const found = await col("vendors").countDocuments({ _id: { $in: [...vendorIds] }, deletedAt: null });
    if (found !== new Set(vendorIds).size) {
      throw Errors.validation([{ path: "vendorIds", message: "One or more vendors do not exist" }]);
    }
  }

  private async assertCustomersExist(customerIds: readonly string[]): Promise<void> {
    if (customerIds.length === 0) return;
    const found = await col("customers").countDocuments({ _id: { $in: [...customerIds] }, deletedAt: null });
    if (found !== new Set(customerIds).size) {
      throw Errors.validation([{ path: "customerIds", message: "One or more customers do not exist" }]);
    }
  }

  /**
   * The 3PL clients typed into the login form, by name. A name that is already a customer is that
   * customer; any other is added with the next free code. Runs in the login's transaction, so a
   * refused login leaves no client behind.
   */
  private async clientsByName(actor: AuthContext, names: readonly string[]): Promise<string[]> {
    if (names.length === 0) return [];
    await lockFor(`customer-codes:${actor.tenantId}`);
    const all = await col("customers").find({ deletedAt: null }, { projection: { name: 1, code: 1, status: 1 } }).toArray();
    const customers = all.map((c) => ({ id: String(c._id), name: String(c.name), status: String(c.status) }));
    let last = Math.max(0, ...all.map((c) => Number(/^CUST(\d{1,6})$/.exec(String(c.code))?.[1] ?? 0)));
    const ids: string[] = [];
    for (const name of names) {
      const known = findClient(customers, name);
      if (known && known.status !== "active") throw Errors.validation([{ path: "newClients", message: `${name} is an inactive client. Ask the admin to make it active.` }]);
      if (known) {
        ids.push(known.id);
        continue;
      }
      // Another spelling of a main client must not become a second customer that takes its place.
      if (mainClientLabel(name)) throw Errors.validation([{ path: "newClients", message: `${name} is a main client and is not set up yet. Ask the admin to add it under Clients.` }]);
      const made = await customersService.create(actor, { code: `CUST${String(++last).padStart(3, "0")}`, name });
      customers.push({ id: made.id, name, status: "active" });
      ids.push(made.id);
    }
    return ids;
  }

  private async systemRoleId(key: SystemRoleKey): Promise<string> {
    const row = await sys("roles").findOne({ key, tenantId: null }, { projection: { _id: 1 } });
    if (!row) throw new Error(`System role ${key} is missing; run the catalog sync`);
    return row._id;
  }

  private async assertAnotherAdmin(excludingMembershipId: string): Promise<void> {
    const auth = currentAuth();
    const roleIds = (await sys("roles").find({ key: "tenant_admin", tenantId: { $in: [null, auth.tenantId] } }, { projection: { _id: 1 } }).toArray()).map(
      (r) => r._id,
    );
    const others = await sys("memberships").countDocuments(
      { $and: [await this.visibility(), { roleId: { $in: roleIds }, status: "active", _id: { $ne: excludingMembershipId } }] },
      { limit: 1 },
    );
    if (others === 0) throw Errors.conflict("The organization must keep at least one active Tenant Admin.");
  }
}

export const usersService = new UsersService();
