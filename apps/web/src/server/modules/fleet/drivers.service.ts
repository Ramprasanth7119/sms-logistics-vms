import "server-only";
import type { DriverDetail, DriverInput, DriverListItem, DriverListQuery, DriverStats, DriverUpdate, Page } from "@vms/contracts";
import { documentExpiryStatus, EXPIRING_SOON_DAYS, uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, col, constraintName, isUniqueViolation, sys, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeRegex } from "../../core/query";
import { addDays, tenantSettings } from "../../core/tenant-settings";
import { accessService } from "@/server/modules/auth/access.service";
import { assertCanGrant } from "@/server/modules/users/grant-policy";
import type { BranchRow, VendorRow } from "../master-data/collections";
import type { AssignmentRow, DriverRow, VehicleRow } from "./collections";
import { assertBranchUsable, vehiclesService } from "./vehicles.service";

// Port of apps/api/src/modules/fleet/drivers.service.ts.

type JoinedDriver = { d: DriverRow; vendorName: string; branchName: string | null };

const LICENCE_TAKEN = "Another driver already has this licence number.";
const CODE_TAKEN = "Another driver already has this ID.";
const USER_LINKED = "This account is already linked to another driver.";

function duplicateMessage(err: unknown): string {
  const c = constraintName(err) ?? "";
  if (c.includes("licence")) return LICENCE_TAKEN;
  if (c.includes("code")) return CODE_TAKEN;
  if (c === "drivers_tenant_user_uq") return USER_LINKED;
  return "This driver already exists.";
}

export class DriversService {
  async list(query: DriverListQuery & { limit: number }): Promise<Page<DriverListItem>> {
    const settings = await tenantSettings();
    const filters: Filter<DriverRow>[] = [{ deletedAt: null }];
    if (query.search) {
      const term = likeRegex(query.search);
      filters.push({ $or: [{ name: term }, { code: term }, { phone: term }, { licenseNumber: term }] });
    }
    if (query.vendorId) filters.push({ vendorId: query.vendorId });
    if (query.branchId) filters.push({ branchId: query.branchId });
    if (query.status) filters.push({ status: query.status });
    if (query.licence === "expired") filters.push({ licenseExpiry: { $lt: settings.today } });
    if (query.licence === "expiring_soon") {
      filters.push({ licenseExpiry: { $gte: settings.today, $lte: addDays(settings.today, EXPIRING_SOON_DAYS) } });
    }
    if (query.assignment) {
      const assigned = (await col("vehicle_driver_assignments").distinct("driverId", { endsAt: null })) as string[];
      filters.push({ _id: query.assignment === "assigned" ? { $in: assigned } : { $nin: assigned } });
    }
    if (query.cursor) filters.push({ code: { $gt: query.cursor } });
    const matched = await col<DriverRow>("drivers")
      .find({ $and: filters }, { sort: { code: 1 }, limit: query.limit + 1 })
      .toArray();
    const rows = await this.joinNames(matched);
    const page = rows.slice(0, query.limit);
    return { items: await this.enrich(page, settings.today), nextCursor: rows.length > query.limit ? page[page.length - 1]!.d.code : null };
  }

  async stats(): Promise<DriverStats> {
    const settings = await tenantSettings();
    const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
    // exists (open assignment of the driver): the assignments the caller can see.
    const assigned = (await col("vehicle_driver_assignments").distinct("driverId", { endsAt: null })) as string[];
    const notInactive = { $ne: ["$status", "inactive"] };
    const count = (cond: Document) => ({ $sum: { $cond: [cond, 1, 0] } });
    const [r] = await col("drivers").aggregate<Record<keyof DriverStats, number>>([
      { $match: { deletedAt: null } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: count({ $eq: ["$status", "active"] }),
          onLeave: count({ $eq: ["$status", "on_leave"] }),
          assigned: count({ $in: ["$_id", assigned] }),
          licenceExpired: count({ $and: [notInactive, { $lt: ["$licenseExpiry", settings.today] }] }),
          licenceExpiringSoon: count({ $and: [notInactive, { $gte: ["$licenseExpiry", settings.today] }, { $lte: ["$licenseExpiry", soon] }] }),
        },
      },
    ]);
    return {
      total: Number(r?.total ?? 0),
      active: Number(r?.active ?? 0),
      assigned: Number(r?.assigned ?? 0),
      onLeave: Number(r?.onLeave ?? 0),
      licenceExpired: Number(r?.licenceExpired ?? 0),
      licenceExpiringSoon: Number(r?.licenceExpiringSoon ?? 0),
    };
  }

  async get(id: string): Promise<DriverDetail> {
    return found((await this.loadMany([id]))[0], "Driver");
  }

  /** Full details of the given drivers that the caller can see (missing ids are omitted). */
  async loadMany(ids: string[]): Promise<DriverDetail[]> {
    if (!ids.length) return [];
    const settings = await tenantSettings();
    const rows = await this.joinNames(await col<DriverRow>("drivers").find({ _id: { $in: ids }, deletedAt: null }).toArray());
    const items = await this.enrich(rows, settings.today);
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
    await tx(async () => {
      await this.assertVendorUsable(input.vendorId);
      if (input.branchId) await assertBranchUsable(input.branchId);
      // A duplicate-key error would abort the MongoDB transaction: check first, keep the catch for races.
      await this.assertUnique(actor.tenantId!, null, { code: input.code, licenseNumber: input.licenseNumber });
      try {
        await col("drivers").insertOne({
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
      await auditService.record({ action: "driver.created", entityType: "driver", entityId: id, after: input });
      await eventsService.emit({ type: "driver.created", aggregateType: "driver", aggregateId: id, vendorId: input.vendorId, payload: { driverId: id, vendorId: input.vendorId } });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: DriverUpdate): Promise<DriverDetail> {
    const { version, vendorId, ...fields } = input;
    await tx(async () => {
      const current = await this.lockDriver(id);
      assertVersion(current, version);
      const patch: Partial<DriverRow> = definedOnly(fields) as Partial<DriverRow>;
      if (fields.branchId) await assertBranchUsable(fields.branchId);
      const open = await this.currentAssignment(id);
      if (vendorId !== undefined && vendorId !== current.vendorId) {
        await this.assertVendorUsable(vendorId);
        if (open) throw Errors.conflict("End the driver's vehicle assignment before moving them to another vendor.");
        if (current.userId) throw Errors.conflict("Remove the driver's app access before moving them to another vendor.");
        patch.vendorId = vendorId;
      }
      if (fields.status && fields.status !== "active" && open) {
        await vehiclesService.endCurrentAssignment(actor, open.vehicleId, new Date(), `Driver ${fields.status.replace("_", " ")}`);
      }
      await this.assertUnique(actor.tenantId!, id, { code: patch.code, licenseNumber: patch.licenseNumber });
      try {
        await col("drivers").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(duplicateMessage(err));
        throw err;
      }
      const diff = changes(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      await auditService.record({ action: "driver.updated", entityType: "driver", entityId: id, ...diff });
      await eventsService.emit({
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
    const membershipId = await tx(async () => {
      const driver = await this.lockDriver(id);
      assertCanGrant(actor, "driver", "self", [driver.vendorId]);
      if (driver.status !== "active") throw Errors.conflict("Only active drivers can get app access.");

      let user = await sys<Doc>("users").findOne({ phone: driver.phone });
      if (!user) {
        const userId = uuidv7();
        await sys("users").insertOne({ id: userId, name: driver.name, phone: driver.phone });
        user = (await sys<Doc>("users").findOne({ _id: userId }))!;
      }
      const role = found(await col<Doc>("roles").findOne({ key: "driver", tenantId: null }, { projection: { _id: 1 } }), "Driver role");
      const existing = await col<Doc>("memberships").findOne({ userId: user._id, tenantId: actor.tenantId! });
      let mId: string;
      if (existing) {
        if (existing.roleId !== role._id) throw Errors.conflict("This phone number already belongs to a user with another role.");
        mId = existing._id;
        await col("memberships").updateOne({ _id: existing._id }, { $set: { status: "active", updatedBy: actor.userId }, $inc: bumpVersion });
      } else {
        // A membership outside the caller's scope would violate memberships_tenant_user_uq on insert
        // (and abort the transaction): report it instead.
        const hidden = await sys<Doc>("memberships").findOne({ userId: user._id, tenantId: actor.tenantId! }, { projection: { roleId: 1 } });
        if (hidden) {
          throw Errors.conflict(
            hidden.roleId !== role._id ? "This phone number already belongs to a user with another role." : "This person already has access to this organization.",
          );
        }
        mId = uuidv7();
        await col("memberships").insertOne({
          id: mId,
          tenantId: actor.tenantId!,
          userId: user._id,
          roleId: role._id,
          scopeType: "self",
          status: "active",
          vendorIds: [driver.vendorId],
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
        await col("membership_vendors").insertOne({ _id: `${mId}:${driver.vendorId}`, tenantId: actor.tenantId!, membershipId: mId, vendorId: driver.vendorId });
      }
      // drivers_tenant_user_uq covers deleted drivers too.
      const linked = await sys<DriverRow>("drivers").findOne({ tenantId: actor.tenantId!, userId: user._id, _id: { $ne: id } }, { projection: { _id: 1 } });
      if (linked) throw Errors.conflict(USER_LINKED);
      try {
        await col("drivers").updateOne({ _id: id }, { $set: { userId: user._id, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(USER_LINKED);
        throw err;
      }
      await auditService.record({ action: "driver.app_access_granted", entityType: "driver", entityId: id, after: { userId: user._id, membershipId: mId } });
      await eventsService.emit({ type: "driver.app_access_granted", aggregateType: "driver", aggregateId: id, vendorId: driver.vendorId, payload: { driverId: id, userId: user._id } });
      return mId;
    });
    await accessService.invalidate(membershipId);
    return this.get(id);
  }

  async revokeAppAccess(actor: AuthContext, id: string): Promise<DriverDetail> {
    const membershipId = await tx(async () => {
      const driver = await this.lockDriver(id);
      if (!driver.userId) throw Errors.conflict("This driver has no app access.");
      const m = await col<Doc>("memberships").findOne({ userId: driver.userId, tenantId: actor.tenantId! });
      if (m) {
        await col("memberships").updateOne({ _id: m._id }, { $set: { status: "disabled", updatedBy: actor.userId }, $inc: bumpVersion });
      }
      await col("drivers").updateOne({ _id: id }, { $set: { userId: null, updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: "driver.app_access_revoked", entityType: "driver", entityId: id, before: { userId: driver.userId } });
      return m?._id ?? null;
    });
    if (membershipId) await accessService.invalidate(membershipId);
    return this.get(id);
  }

  // ── internals ──

  /** SELECT … FOR UPDATE: inside tx() the read joins the transaction. */
  private async lockDriver(id: string): Promise<DriverRow> {
    return found(await col<DriverRow>("drivers").findOne({ _id: id, deletedAt: null }), "Driver");
  }

  /** drivers_tenant_licence_uq / drivers_tenant_code_uq apply to the whole tenant, whatever the caller's scope. */
  private async assertUnique(tenantId: string, selfId: string | null, values: { code?: string; licenseNumber?: string }): Promise<void> {
    const not = selfId ? { _id: { $ne: selfId } } : {};
    if (values.licenseNumber !== undefined) {
      if (await sys<DriverRow>("drivers").findOne({ tenantId, licenseNumber: values.licenseNumber, deletedAt: null, ...not }, { projection: { _id: 1 } })) {
        throw Errors.conflict(LICENCE_TAKEN);
      }
    }
    if (values.code !== undefined) {
      if (await sys<DriverRow>("drivers").findOne({ tenantId, code: values.code, deletedAt: null, ...not }, { projection: { _id: 1 } })) {
        throw Errors.conflict(CODE_TAKEN);
      }
    }
  }

  /** INNER JOIN vendors, LEFT JOIN branches. */
  private async joinNames(drivers: DriverRow[]): Promise<JoinedDriver[]> {
    if (!drivers.length) return [];
    const vendorIds = [...new Set(drivers.map((d) => d.vendorId))];
    const branchIds = [...new Set(drivers.map((d) => d.branchId).filter((b): b is string => !!b))];
    const vendors = await col<VendorRow>("vendors").find({ _id: { $in: vendorIds } }, { projection: { name: 1 } }).toArray();
    const branches = branchIds.length ? await col<BranchRow>("branches").find({ _id: { $in: branchIds } }, { projection: { name: 1 } }).toArray() : [];
    const vendorName = new Map(vendors.map((v) => [v._id, v.name]));
    const branchName = new Map(branches.map((b) => [b._id, b.name]));
    return drivers
      .filter((d) => vendorName.has(d.vendorId))
      .map((d) => ({ d, vendorName: vendorName.get(d.vendorId)!, branchName: (d.branchId && branchName.get(d.branchId)) || null }));
  }

  private async enrich(rows: JoinedDriver[], today: string): Promise<DriverListItem[]> {
    if (!rows.length) return [];
    const open = await col<AssignmentRow>("vehicle_driver_assignments")
      .find({ driverId: { $in: rows.map((r) => r.d.id) }, endsAt: null }, { projection: { driverId: 1, vehicleId: 1 } })
      .toArray();
    const vehicleRows = open.length
      ? await col<VehicleRow>("vehicles").find({ _id: { $in: open.map((a) => a.vehicleId) } }, { projection: { registrationNumber: 1 } }).toArray()
      : [];
    const current = open.flatMap((a) => {
      const v = vehicleRows.find((x) => x._id === a.vehicleId);
      return v ? [{ driverId: a.driverId, vehicleId: v._id, registrationNumber: v.registrationNumber }] : [];
    });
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

  private async currentAssignment(driverId: string) {
    return col<AssignmentRow>("vehicle_driver_assignments").findOne({ driverId, endsAt: null });
  }

  private async assertVendorUsable(vendorId: string): Promise<void> {
    const vendor = await col<VendorRow>("vendors").findOne({ _id: vendorId, deletedAt: null }, { projection: { status: 1 } });
    if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
    if (vendor.status !== "active") throw Errors.validation([{ path: "vendorId", message: "The vendor is inactive" }]);
  }
}

export const driversService = new DriversService();
