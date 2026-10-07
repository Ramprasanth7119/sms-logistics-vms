import { Injectable } from "@nestjs/common";
import type { DriverStats, DriverDetail, DriverInput, DriverListItem, DriverListQuery, DriverUpdate, Page } from "@vms/contracts";
import {
  branches,
  drivers,
  membershipVendors,
  memberships,
  roles,
  type Transaction,
  users,
  vehicleDriverAssignments,
  vehicles,
  vendors,
} from "@vms/db";
import { documentExpiryStatus, EXPIRING_SOON_DAYS, uuidv7 } from "@vms/domain";
import { and, asc, eq, gt, gte, ilike, inArray, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { constraintName, isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeTerm } from "../../common/query";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { AccessService } from "../auth/access.service";
import { EventsService } from "../events/events.service";
import { assertCanGrant } from "../users/grant-policy";
import { assertBranchUsable, VehiclesService } from "./vehicles.service";

type DriverRow = typeof drivers.$inferSelect;

function duplicateMessage(err: unknown): string {
  const c = constraintName(err) ?? "";
  if (c.includes("licence")) return "Another driver already has this licence number.";
  if (c.includes("code")) return "Another driver already has this ID.";
  return "This driver already exists.";
}

@Injectable()
export class DriversService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly access: AccessService,
    private readonly vehiclesService: VehiclesService,
  ) {}

  list(query: DriverListQuery & { limit: number }): Promise<Page<DriverListItem>> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const filters: SQL[] = [isNull(drivers.deletedAt)];
      if (query.search) {
        const term = likeTerm(query.search);
        filters.push(or(ilike(drivers.name, term), ilike(drivers.code, term), ilike(drivers.phone, term), ilike(drivers.licenseNumber, term))!);
      }
      if (query.vendorId) filters.push(eq(drivers.vendorId, query.vendorId));
      if (query.branchId) filters.push(eq(drivers.branchId, query.branchId));
      if (query.status) filters.push(eq(drivers.status, query.status));
      if (query.licence === "expired") filters.push(lt(drivers.licenseExpiry, settings.today));
      if (query.licence === "expiring_soon") {
        filters.push(and(gte(drivers.licenseExpiry, settings.today), lte(drivers.licenseExpiry, addDays(settings.today, EXPIRING_SOON_DAYS)))!);
      }
      if (query.cursor) filters.push(gt(drivers.code, query.cursor));
      const rows = await this.baseQuery(tx).where(and(...filters)).orderBy(asc(drivers.code)).limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      return { items: await this.enrich(tx, page, settings.today), nextCursor: rows.length > query.limit ? page[page.length - 1]!.d.code : null };
    });
  }

  stats(): Promise<DriverStats> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
      const [r] = await tx.execute<Record<keyof DriverStats, number>>(sql`
        select count(*)::int as total,
          count(*) filter (where status = 'active')::int as active,
          count(*) filter (where status = 'on_leave')::int as "onLeave",
          count(*) filter (where exists (select 1 from ${vehicleDriverAssignments} a where a.driver_id = d.id and a.ends_at is null))::int as assigned,
          count(*) filter (where status <> 'inactive' and license_expiry < ${settings.today})::int as "licenceExpired",
          count(*) filter (where status <> 'inactive' and license_expiry >= ${settings.today} and license_expiry <= ${soon})::int as "licenceExpiringSoon"
        from ${drivers} d where d.deleted_at is null`).then((x) => x.rows);
      return {
        total: Number(r?.total ?? 0),
        active: Number(r?.active ?? 0),
        assigned: Number(r?.assigned ?? 0),
        onLeave: Number(r?.onLeave ?? 0),
        licenceExpired: Number(r?.licenceExpired ?? 0),
        licenceExpiringSoon: Number(r?.licenceExpiringSoon ?? 0),
      };
    });
  }

  get(id: string): Promise<DriverDetail> {
    return this.db.tx(async (tx) => found((await this.loadMany(tx, [id]))[0], "Driver"));
  }

  /** Full details of the given drivers that the caller can see (missing ids are omitted). */
  async loadMany(tx: Transaction, ids: string[]): Promise<DriverDetail[]> {
    if (!ids.length) return [];
    const settings = await tenantSettings(tx);
    const rows = await this.baseQuery(tx).where(and(inArray(drivers.id, ids), isNull(drivers.deletedAt)));
    const items = await this.enrich(tx, rows, settings.today);
    return rows.map(({ d }, i) => ({
      ...items[i]!,
      licenseClass: d.licenseClass,
      joiningDate: d.joiningDate,
      emergencyContact: (d.emergencyContact as DriverDetail["emergencyContact"]) ?? null,
      notes: d.notes,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      version: d.version,
    }));
  }

  async create(actor: AuthContext, input: DriverInput): Promise<DriverDetail> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      await this.assertVendorUsable(tx, input.vendorId);
      if (input.branchId) await assertBranchUsable(tx, input.branchId);
      try {
        await tx.insert(drivers).values({
          id,
          tenantId: actor.tenantId!,
          vendorId: input.vendorId,
          branchId: input.branchId ?? null,
          code: input.code,
          name: input.name,
          phone: input.phone,
          licenseNumber: input.licenseNumber,
          licenseClass: input.licenseClass ?? null,
          licenseExpiry: input.licenseExpiry,
          joiningDate: input.joiningDate ?? null,
          emergencyContact: input.emergencyContact ?? null,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(duplicateMessage(err));
        throw err;
      }
      await this.audit.record(tx, { action: "driver.created", entityType: "driver", entityId: id, after: input });
      await this.events.emit(tx, { type: "driver.created", aggregateType: "driver", aggregateId: id, vendorId: input.vendorId, payload: { driverId: id, vendorId: input.vendorId } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: DriverUpdate): Promise<DriverDetail> {
    const { version, vendorId, ...fields } = input;
    await this.db.tx(async (tx) => {
      const current = found((await tx.select().from(drivers).where(and(eq(drivers.id, id), isNull(drivers.deletedAt))).for("update"))[0], "Driver");
      assertVersion(current, version);
      const patch: Partial<DriverRow> = definedOnly(fields) as Partial<DriverRow>;
      if (fields.branchId) await assertBranchUsable(tx, fields.branchId);
      const open = await this.currentAssignment(tx, id);
      if (vendorId !== undefined && vendorId !== current.vendorId) {
        await this.assertVendorUsable(tx, vendorId);
        if (open) throw Errors.conflict("End the driver's vehicle assignment before moving them to another vendor.");
        if (current.userId) throw Errors.conflict("Remove the driver's app access before moving them to another vendor.");
        patch.vendorId = vendorId;
      }
      if (fields.status && fields.status !== "active" && open) {
        await this.vehiclesService.endCurrentAssignment(tx, actor, open.vehicleId, new Date(), `Driver ${fields.status.replace("_", " ")}`);
      }
      try {
        await tx.update(drivers).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(drivers.version) }).where(eq(drivers.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(duplicateMessage(err));
        throw err;
      }
      const diff = changes(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      await this.audit.record(tx, { action: "driver.updated", entityType: "driver", entityId: id, ...diff });
      await this.events.emit(tx, {
        type: "driver.updated",
        aggregateType: "driver",
        aggregateId: id,
        vendorId: patch.vendorId ?? current.vendorId,
        payload: { driverId: id, changed: Object.keys(diff.after) },
      });
    });
    return this.get(id);
  }

  /** Give the driver a sign-in for the driver app: phone OTP, role Driver, scope = own records in their vendor. */
  async grantAppAccess(actor: AuthContext, id: string): Promise<DriverDetail> {
    const membershipId = await this.db.tx(async (tx) => {
      const driver = found((await tx.select().from(drivers).where(and(eq(drivers.id, id), isNull(drivers.deletedAt))).for("update"))[0], "Driver");
      assertCanGrant(actor, "driver", "self", [driver.vendorId]);
      if (driver.status !== "active") throw Errors.conflict("Only active drivers can get app access.");

      let user = (await tx.select().from(users).where(eq(users.phone, driver.phone)))[0];
      if (!user) {
        const userId = uuidv7();
        await tx.insert(users).values({ id: userId, name: driver.name, phone: driver.phone });
        user = (await tx.select().from(users).where(eq(users.id, userId)))[0]!;
      }
      const role = found((await tx.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "driver"), isNull(roles.tenantId))))[0], "Driver role");
      const existing = (await tx.select().from(memberships).where(and(eq(memberships.userId, user.id), eq(memberships.tenantId, actor.tenantId!))))[0];
      let mId: string;
      if (existing) {
        if (existing.roleId !== role.id) throw Errors.conflict("This phone number already belongs to a user with another role.");
        mId = existing.id;
        await tx
          .update(memberships)
          .set({ status: "active", updatedBy: actor.userId, version: bumpVersion(memberships.version) })
          .where(eq(memberships.id, existing.id));
      } else {
        mId = uuidv7();
        await tx.insert(memberships).values({ id: mId, tenantId: actor.tenantId!, userId: user.id, roleId: role.id, scopeType: "self", status: "active", createdBy: actor.userId, updatedBy: actor.userId });
        await tx.insert(membershipVendors).values({ tenantId: actor.tenantId!, membershipId: mId, vendorId: driver.vendorId });
      }
      try {
        await tx.update(drivers).set({ userId: user.id, updatedBy: actor.userId, version: bumpVersion(drivers.version) }).where(eq(drivers.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("This account is already linked to another driver.");
        throw err;
      }
      await this.audit.record(tx, { action: "driver.app_access_granted", entityType: "driver", entityId: id, after: { userId: user.id, membershipId: mId } });
      await this.events.emit(tx, { type: "driver.app_access_granted", aggregateType: "driver", aggregateId: id, vendorId: driver.vendorId, payload: { driverId: id, userId: user.id } });
      return mId;
    });
    await this.access.invalidate(membershipId);
    return this.get(id);
  }

  async revokeAppAccess(actor: AuthContext, id: string): Promise<DriverDetail> {
    const membershipId = await this.db.tx(async (tx) => {
      const driver = found((await tx.select().from(drivers).where(and(eq(drivers.id, id), isNull(drivers.deletedAt))).for("update"))[0], "Driver");
      if (!driver.userId) throw Errors.conflict("This driver has no app access.");
      const m = (await tx.select().from(memberships).where(and(eq(memberships.userId, driver.userId), eq(memberships.tenantId, actor.tenantId!))))[0];
      if (m) {
        await tx.update(memberships).set({ status: "disabled", updatedBy: actor.userId, version: bumpVersion(memberships.version) }).where(eq(memberships.id, m.id));
      }
      await tx.update(drivers).set({ userId: null, updatedBy: actor.userId, version: bumpVersion(drivers.version) }).where(eq(drivers.id, id));
      await this.audit.record(tx, { action: "driver.app_access_revoked", entityType: "driver", entityId: id, before: { userId: driver.userId } });
      return m?.id ?? null;
    });
    if (membershipId) await this.access.invalidate(membershipId);
    return this.get(id);
  }

  // ── internals ──

  private baseQuery(tx: Transaction) {
    return tx
      .select({ d: drivers, vendorName: vendors.name, branchName: branches.name })
      .from(drivers)
      .innerJoin(vendors, eq(vendors.id, drivers.vendorId))
      .leftJoin(branches, eq(branches.id, drivers.branchId))
      .$dynamic();
  }

  private async enrich(tx: Transaction, rows: { d: DriverRow; vendorName: string; branchName: string | null }[], today: string): Promise<DriverListItem[]> {
    if (!rows.length) return [];
    const current = await tx
      .select({ driverId: vehicleDriverAssignments.driverId, vehicleId: vehicles.id, registrationNumber: vehicles.registrationNumber })
      .from(vehicleDriverAssignments)
      .innerJoin(vehicles, eq(vehicles.id, vehicleDriverAssignments.vehicleId))
      .where(and(inArray(vehicleDriverAssignments.driverId, rows.map((r) => r.d.id)), isNull(vehicleDriverAssignments.endsAt)));
    return rows.map(({ d, vendorName, branchName }) => {
      const a = current.find((c) => c.driverId === d.id);
      return {
        id: d.id,
        code: d.code,
        name: d.name,
        phone: d.phone,
        vendor: { id: d.vendorId, name: vendorName },
        branch: d.branchId && branchName ? { id: d.branchId, name: branchName } : null,
        status: d.status as DriverListItem["status"],
        licenseNumber: d.licenseNumber,
        licenseExpiry: d.licenseExpiry,
        licenseStatus: documentExpiryStatus(d.licenseExpiry, today),
        vehicle: a ? { id: a.vehicleId, registrationNumber: a.registrationNumber } : null,
        hasAppAccess: d.userId !== null,
        performanceScore: d.performanceScore,
      };
    });
  }

  private async currentAssignment(tx: Transaction, driverId: string) {
    return (await tx.select().from(vehicleDriverAssignments).where(and(eq(vehicleDriverAssignments.driverId, driverId), isNull(vehicleDriverAssignments.endsAt))))[0];
  }

  private async assertVendorUsable(tx: Transaction, vendorId: string): Promise<void> {
    const vendor = (await tx.select({ status: vendors.status }).from(vendors).where(and(eq(vendors.id, vendorId), isNull(vendors.deletedAt))))[0];
    if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
    if (vendor.status !== "active") throw Errors.validation([{ path: "vendorId", message: "The vendor is inactive" }]);
  }
}
