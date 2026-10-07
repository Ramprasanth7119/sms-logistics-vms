import { Injectable } from "@nestjs/common";
import type { CreateUserRequest, ListUsersQuery, Page, UpdateMembershipRequest, UserListItem } from "@vms/contracts";
import { membershipVendors, memberships, roles, tenants, type Transaction, users, vendors } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import type { ScopeType, SystemRoleKey } from "@vms/permissions";
import { and, desc, eq, ilike, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { type AuthContext, requestContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { AccessService } from "../auth/access.service";
import { AuthService } from "../auth/auth.service";
import { UserDirectoryService } from "../auth/user-directory.service";
import { EventsService } from "../events/events.service";
import { assertCanGrant, canAssignRole } from "./grant-policy";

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
};

/** Users of the current tenant, managed through memberships. Row-level security limits vendor admins to their vendors. */
@Injectable()
export class UsersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly access: AccessService,
    private readonly authService: AuthService,
    private readonly directory: UserDirectoryService,
  ) {}

  async list(query: ListUsersQuery): Promise<Page<UserListItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (query.status) filters.push(eq(memberships.status, query.status));
      if (query.roleKey) filters.push(eq(roles.key, query.roleKey));
      if (query.search) {
        const term = `%${query.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
        filters.push(or(ilike(users.name, term), ilike(users.email, term), ilike(users.phone, term))!);
      }
      if (query.cursor) filters.push(lt(memberships.id, query.cursor));

      const rows = await this.baseQuery(tx)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(memberships.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      return {
        items: await this.withVendors(tx, page),
        nextCursor: rows.length > query.limit ? page[page.length - 1]!.membershipId : null,
      };
    });
  }

  async get(membershipId: string): Promise<UserListItem> {
    return this.db.tx(async (tx) => {
      const row = (await this.baseQuery(tx).where(eq(memberships.id, membershipId)))[0];
      if (!row) throw Errors.notFound("User");
      return (await this.withVendors(tx, [row]))[0]!;
    });
  }

  async create(actor: AuthContext, input: CreateUserRequest): Promise<UserListItem> {
    assertCanGrant(actor, input.roleKey, input.scopeType, input.vendorIds);
    const tenantId = actor.tenantId!;

    const outcome = await this.db.tx(async (tx) => {
      await this.assertVendorsVisible(tx, input.vendorIds);
      const roleId = await this.systemRoleId(tx, input.roleKey);

      const byEmail = input.email
        ? (await tx.select().from(users).where(sql`lower(${users.email}) = ${input.email}`))[0]
        : undefined;
      const byPhone = input.phone ? (await tx.select().from(users).where(eq(users.phone, input.phone)))[0] : undefined;
      if (byEmail && byPhone && byEmail.id !== byPhone.id) {
        throw Errors.conflict("The email and phone number belong to different people.");
      }
      let user = byEmail ?? byPhone;
      let createdUser = false;
      if (!user) {
        const id = uuidv7();
        await tx.insert(users).values({ id, name: input.name, email: input.email ?? null, phone: input.phone ?? null });
        user = (await tx.select().from(users).where(eq(users.id, id)))[0]!;
        createdUser = true;
      }

      // Email users without a password must accept an invitation; phone users sign in with OTP.
      const status = user.email && !user.passwordHash ? "invited" : "active";
      const membershipId = uuidv7();
      try {
        await tx.insert(memberships).values({
          id: membershipId,
          tenantId,
          userId: user.id,
          roleId,
          scopeType: input.scopeType,
          status,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("This person already has access to this organization.");
        throw err;
      }
      if (input.vendorIds.length) {
        await tx.insert(membershipVendors).values(input.vendorIds.map((vendorId) => ({ tenantId, membershipId, vendorId })));
      }

      const after = { userId: user.id, name: user.name, email: user.email, phone: user.phone, roleKey: input.roleKey, scopeType: input.scopeType, vendorIds: input.vendorIds, status };
      await this.audit.record(tx, { action: "membership.created", entityType: "membership", entityId: membershipId, after: { ...after, createdUser } });
      await this.events.emit(tx, {
        type: status === "invited" ? "user.invited" : "membership.created",
        aggregateType: "membership",
        aggregateId: membershipId,
        vendorId: input.vendorIds[0] ?? null,
        payload: { membershipId, userId: user.id, roleKey: input.roleKey, scopeType: input.scopeType, vendorIds: input.vendorIds },
      });
      const tenant = (await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)))[0];
      return { membershipId, user, status, tenantName: tenant?.name ?? "your organization" };
    });

    if (outcome.status === "invited" && outcome.user.email) {
      await this.authService.sendInvite(outcome.user.id, outcome.user.email, outcome.user.name, outcome.tenantName);
    }
    return this.get(outcome.membershipId);
  }

  async update(actor: AuthContext, membershipId: string, input: UpdateMembershipRequest): Promise<UserListItem> {
    const result = await this.db.tx(async (tx) => {
      const current = (await this.baseQuery(tx).where(eq(memberships.id, membershipId)).for("update", { of: memberships }))[0];
      if (!current) throw Errors.notFound("User");
      if (current.userId === actor.userId) throw Errors.forbidden("You cannot change your own access.");
      if (current.version !== input.version) throw Errors.versionConflict();
      if (!canAssignRole(actor, current.roleKey as SystemRoleKey)) {
        throw Errors.forbidden("You cannot change the access of someone with more access than you.");
      }

      const currentVendors = (await tx
        .select({ vendorId: membershipVendors.vendorId })
        .from(membershipVendors)
        .where(eq(membershipVendors.membershipId, membershipId))).map((r) => r.vendorId);

      const roleKey = (input.roleKey ?? current.roleKey) as SystemRoleKey;
      const scopeType = (input.scopeType ?? current.scopeType) as ScopeType;
      const vendorIds = scopeType === "tenant" ? [] : (input.vendorIds ?? currentVendors);
      if (scopeType !== "tenant" && vendorIds.length === 0) {
        throw Errors.validation([{ path: "vendorIds", message: "Select at least one vendor" }]);
      }
      if (scopeType === "self" && vendorIds.length !== 1) {
        throw Errors.validation([{ path: "vendorIds", message: "A driver belongs to exactly one vendor" }]);
      }
      const accessChanged = input.roleKey !== undefined || input.scopeType !== undefined || input.vendorIds !== undefined;
      if (accessChanged) {
        assertCanGrant(actor, roleKey, scopeType, vendorIds);
        await this.assertVendorsVisible(tx, vendorIds);
      }

      const nextStatus = input.status ?? (current.status === "invited" ? "invited" : current.status);
      const losesAdmin = current.roleKey === "tenant_admin" && current.status === "active" && (roleKey !== "tenant_admin" || nextStatus !== "active");
      if (losesAdmin) await this.assertAnotherAdmin(tx, membershipId);

      const roleId = await this.systemRoleId(tx, roleKey);
      await tx
        .update(memberships)
        .set({ roleId, scopeType, status: nextStatus, updatedBy: actor.userId, version: sql`${memberships.version} + 1` })
        .where(and(eq(memberships.id, membershipId), eq(memberships.version, input.version)));
      if (accessChanged) {
        await tx.delete(membershipVendors).where(eq(membershipVendors.membershipId, membershipId));
        if (vendorIds.length) {
          await tx.insert(membershipVendors).values(vendorIds.map((vendorId) => ({ tenantId: actor.tenantId!, membershipId, vendorId })));
        }
      }

      const before = { roleKey: current.roleKey, scopeType: current.scopeType, vendorIds: currentVendors, status: current.status };
      const after = { roleKey, scopeType, vendorIds, status: nextStatus };
      await this.audit.record(tx, { action: "membership.updated", entityType: "membership", entityId: membershipId, before, after });
      await this.events.emit(tx, {
        type: "membership.updated",
        aggregateType: "membership",
        aggregateId: membershipId,
        vendorId: vendorIds[0] ?? null,
        payload: { membershipId, userId: current.userId, before, after },
      });
      return current.userId;
    });

    await this.access.invalidate(membershipId);
    await this.directory.invalidate(result);
    return this.get(membershipId);
  }

  async resendInvite(membershipId: string): Promise<void> {
    const target = await this.db.tx(async (tx) => {
      const row = (await this.baseQuery(tx).where(eq(memberships.id, membershipId)))[0];
      if (!row) throw Errors.notFound("User");
      if (row.status !== "invited" || !row.email) throw Errors.conflict("Only pending invitations can be resent.");
      const tenant = (await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, requestContext.require().auth!.tenantId!)))[0];
      await this.audit.record(tx, { action: "membership.invite_resent", entityType: "membership", entityId: membershipId });
      return { ...row, tenantName: tenant?.name ?? "your organization" };
    });
    await this.authService.sendInvite(target.userId, target.email!, target.name, target.tenantName);
  }

  // ── internals ──

  private baseQuery(tx: Transaction) {
    return tx
      .select({
        membershipId: memberships.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        status: memberships.status,
        roleKey: roles.key,
        roleName: roles.name,
        scopeType: memberships.scopeType,
        mfaEnabled: users.mfaEnabled,
        lastLoginAt: users.lastLoginAt,
        createdAt: memberships.createdAt,
        version: memberships.version,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .$dynamic();
  }

  private async withVendors(tx: Transaction, rows: MembershipRow[]): Promise<UserListItem[]> {
    if (rows.length === 0) return [];
    const links = await tx
      .select({ membershipId: membershipVendors.membershipId, id: vendors.id, name: vendors.name })
      .from(membershipVendors)
      .innerJoin(vendors, eq(vendors.id, membershipVendors.vendorId))
      .where(inArray(membershipVendors.membershipId, rows.map((r) => r.membershipId)));
    return rows.map((r) => ({
      membershipId: r.membershipId,
      userId: r.userId,
      name: r.name,
      email: r.email,
      phone: r.phone,
      status: r.status as UserListItem["status"],
      role: { key: r.roleKey, name: r.roleName },
      scopeType: r.scopeType as ScopeType,
      vendors: links.filter((l) => l.membershipId === r.membershipId).map((l) => ({ id: l.id, name: l.name })),
      mfaEnabled: r.mfaEnabled,
      lastLoginAt: r.lastLoginAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    }));
  }

  private async assertVendorsVisible(tx: Transaction, vendorIds: readonly string[]): Promise<void> {
    if (vendorIds.length === 0) return;
    const found = await tx
      .select({ id: vendors.id })
      .from(vendors)
      .where(and(inArray(vendors.id, [...vendorIds]), isNull(vendors.deletedAt)));
    if (found.length !== new Set(vendorIds).size) {
      throw Errors.validation([{ path: "vendorIds", message: "One or more vendors do not exist" }]);
    }
  }

  private async systemRoleId(tx: Transaction, key: SystemRoleKey): Promise<string> {
    const row = (await tx.select({ id: roles.id }).from(roles).where(and(eq(roles.key, key), isNull(roles.tenantId))))[0];
    if (!row) throw new Error(`System role ${key} is missing; run migrations`);
    return row.id;
  }

  private async assertAnotherAdmin(tx: Transaction, excludingMembershipId: string): Promise<void> {
    const others = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .where(and(eq(roles.key, "tenant_admin"), eq(memberships.status, "active"), ne(memberships.id, excludingMembershipId)))
      .limit(1);
    if (others.length === 0) throw Errors.conflict("The organization must keep at least one active Tenant Admin.");
  }
}

