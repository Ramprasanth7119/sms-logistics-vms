import "server-only";
import type {
  AssignDriverRequest,
  AssignmentItem,
  Page,
  VehicleDetail,
  VehicleInput,
  VehicleListItem,
  VehicleListQuery,
  VehicleStats,
  VehicleUpdate,
} from "@vms/contracts";
import { REQUIRED_DOCUMENTS, VEHICLE_TYPE_LABELS } from "@vms/contracts";
import {
  EXPIRING_SOON_DAYS,
  normalizeRegistration,
  registrationError,
  uuidv7,
  vehicleDisplayStatus,
  type VehicleLifecycle,
  type VehicleOperational,
} from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, col, isUniqueViolation, sys, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeRegex } from "../../core/query";
import { addDays, tenantSettings } from "../../core/tenant-settings";
import type { BranchRow, VendorRow } from "../master-data/collections";
import type { AssignmentRow, DeviceAssignmentRow, DeviceRow, DocumentRow, DriverRow, VehicleRow } from "./collections";
import { numeric } from "./numeric";

// Port of apps/api/src/modules/fleet/vehicles.service.ts (Vehicle 360: list, detail, stats,
// lifecycle, driver assignments, vendor moves). Status derivation comes from @vms/domain.

type Telemetry = "running" | "idle" | "offline" | null;
type JoinedVehicle = { v: VehicleRow; vendorName: string; branchName: string | null };
type CurrentTripRow = { _id: string; vehicleId: string; driverId: string | null; code: string; lrNumber: string | null; status: string; heldFromStatus: string | null };

/** Trip statuses that tie a vehicle to a trip; "under way" ones win over a planned load (as on the board). */
const OPEN_TRIP = ["assigned", "dispatched", "running", "arrived", "on_hold"];
const UNDERWAY_TRIP = ["dispatched", "running", "arrived"];
type StateRow = { vehicleId: string; connectivity: string; motion: string };

/** numeric(p, scale) columns of vehicles: inputs are stored the way PostgreSQL returned them. */
const NUMERIC_SCALES = { capacityTonnes: 2, tankCapacityLitres: 1, purchasePrice: 2, leaseMonthlyAmount: 2, odometerKm: 1 } as const;

/** Telemetry as the display status uses it (null without GPS). */
function telemetryOf(state: { connectivity: string; motion: string } | null | undefined): Telemetry {
  if (!state) return null;
  if (state.connectivity === "offline") return "offline";
  return state.motion === "moving" ? "running" : "idle";
}

/**
 * Condition for a display status, mirroring vehicleDisplayStatus(). Applied after the vehicle_states
 * lookup: `_state` is the vehicle's state document, missing without GPS (the old LEFT JOIN).
 */
function displayStatusFilter(status: NonNullable<VehicleListQuery["status"]>): Filter<Document> {
  const active = { lifecycleStatus: "active" };
  // coalesce(connectivity, 'online') <> 'offline'
  const notOffline = { "_state.connectivity": { $ne: "offline" } };
  switch (status) {
    case "inactive":
      return { lifecycleStatus: { $ne: "active" } };
    case "maintenance":
      return { ...active, operationalStatus: "maintenance" };
    case "offline":
      return { ...active, operationalStatus: { $ne: "maintenance" }, "_state.connectivity": "offline" };
    case "running":
      // coalesce(motion, 'moving') = 'moving'
      return { ...active, operationalStatus: "on_trip", ...notOffline, "_state.motion": { $in: ["moving", null] } };
    case "idle":
      return { ...active, operationalStatus: "on_trip", ...notOffline, "_state.motion": { $in: ["idle", "stopped"] } };
    case "on_trip":
      return { ...active, operationalStatus: "on_trip", ...notOffline };
    case "assigned":
      return { ...active, operationalStatus: "assigned", ...notOffline };
    case "available":
      return { ...active, operationalStatus: "available", ...notOffline };
  }
}

/** Store decimal inputs as numeric strings with the column's scale. */
function normalizeNumerics<T extends Record<string, unknown>>(values: T): T {
  const out: Record<string, unknown> = { ...values };
  for (const [key, scale] of Object.entries(NUMERIC_SCALES)) {
    if (out[key] !== undefined) out[key] = numeric(out[key] as string | null, scale);
  }
  return out as T;
}

const lookupState: Document[] = [
  { $lookup: { from: "vehicle_states", localField: "_id", foreignField: "vehicleId", as: "_states" } },
  { $addFields: { _state: { $arrayElemAt: ["$_states", 0] } } },
];

export class VehiclesService {
  async list(query: VehicleListQuery & { limit: number }): Promise<Page<VehicleListItem>> {
    const and: Filter<Doc>[] = [{ deletedAt: null }];
    if (query.search) {
      const normalized = normalizeRegistration(query.search);
      const term = query.search.toLowerCase();
      const types = Object.entries(VEHICLE_TYPE_LABELS)
        .filter(([key, label]) => key.includes(term) || label.toLowerCase().includes(term))
        .map(([key]) => key);
      const drivers = await col<DriverRow>("drivers").find({ name: likeRegex(query.search), deletedAt: null }, { projection: { _id: 1 } }).toArray();
      const driven = drivers.length ? await this.vehiclesWithOpen("vehicle_driver_assignments", { driverId: { $in: drivers.map((d) => d._id) } }) : [];
      and.push({
        $or: [
          { registrationNumber: likeRegex(normalized) },
          { make: likeRegex(query.search) },
          { model: likeRegex(query.search) },
          ...(types.length ? [{ vehicleType: { $in: types } }] : []),
          ...(driven.length ? [{ _id: { $in: driven } }] : []),
        ],
      });
    }
    if (query.driver) {
      const ids = await this.vehiclesWithOpen("vehicle_driver_assignments", {});
      and.push({ _id: query.driver === "with" ? { $in: ids } : { $nin: ids } });
    }
    if (query.gps) {
      const ids = await this.vehiclesWithOpen("device_assignments", { deviceKind: "gps" });
      and.push({ _id: query.gps === "yes" ? { $in: ids } : { $nin: ids } });
    }
    if (query.docs) {
      const settings = await tenantSettings();
      const current = { ownerType: "vehicle", isCurrent: 1, deletedAt: null };
      const expired = (await col("documents").distinct("ownerId", { ...current, expiresOn: { $lt: settings.today } })) as string[];
      const expiring = (await col("documents").distinct("ownerId", { ...current, expiresOn: { $gte: settings.today, $lte: addDays(settings.today, EXPIRING_SOON_DAYS) } })) as string[];
      const complete = await this.vehiclesWithAllRequired();
      // Same precedence as the badge: expired, expiring soon, missing, else complete.
      if (query.docs === "expired") and.push({ _id: { $in: expired } });
      else if (query.docs === "expiring") and.push({ _id: { $in: expiring, $nin: expired } });
      else if (query.docs === "missing") and.push({ _id: { $nin: [...expired, ...expiring, ...complete] } });
      else if (query.docs === "attention") and.push({ $or: [{ _id: { $in: [...expired, ...expiring] } }, { _id: { $nin: complete } }] });
      else and.push({ _id: { $in: complete, $nin: [...expired, ...expiring] } });
    }
    if (query.vendorId) and.push({ vendorId: query.vendorId });
    if (query.branchId) and.push({ branchId: query.branchId });
    if (query.vehicleType) and.push({ vehicleType: query.vehicleType });
    if (query.lifecycle) and.push({ lifecycleStatus: query.lifecycle });
    else and.push({ lifecycleStatus: { $ne: "archived" } });
    if (query.cursor) and.push({ registrationNumber: { $gt: query.cursor } });

    const rows = await col<VehicleRow>("vehicles").aggregate<VehicleRow>([
      { $match: { $and: and } },
      ...(query.status ? [...lookupState, { $match: displayStatusFilter(query.status) }, { $project: { _states: 0, _state: 0 } }] : []),
      { $sort: { registrationNumber: 1 } },
      { $limit: query.limit + 1 },
    ]);
    const page = rows.slice(0, query.limit);
    const items = await this.enrich(await this.joinNames(page));
    return { items, nextCursor: rows.length > query.limit ? page[page.length - 1]!.registrationNumber : null };
  }

  get(id: string): Promise<VehicleDetail> {
    return this.load(id);
  }

  /** Counts by display status and document alerts, within the caller's scope. */
  async stats(): Promise<VehicleStats> {
    const settings = await tenantSettings();
    const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
    const rows = await col("vehicles").aggregate<{
      _id: { lifecycle: string; operational: string; connectivity?: string | null; motion?: string | null };
      n: number;
    }>([
      { $match: { deletedAt: null, lifecycleStatus: { $ne: "archived" } } },
      ...lookupState,
      {
        $group: {
          _id: { lifecycle: "$lifecycleStatus", operational: "$operationalStatus", connectivity: "$_state.connectivity", motion: "$_state.motion" },
          n: { $sum: 1 },
        },
      },
    ]);
    const byStatus: VehicleStats["byStatus"] = { available: 0, assigned: 0, running: 0, idle: 0, maintenance: 0, offline: 0, inactive: 0 };
    for (const r of rows) {
      const { connectivity, motion } = r._id;
      const telemetry = telemetryOf(connectivity && motion ? { connectivity, motion } : null);
      byStatus[vehicleDisplayStatus({ lifecycle: r._id.lifecycle as VehicleLifecycle, operational: r._id.operational as VehicleOperational, telemetry })] += r.n;
    }
    // Active vehicles without an open GPS installation.
    const active = (await col("vehicles").distinct("_id", { deletedAt: null, lifecycleStatus: "active" })) as string[];
    const withGps = active.length ? await col("device_assignments").distinct("vehicleId", { vehicleId: { $in: active }, deviceKind: "gps", endsAt: null }) : [];
    // Vehicles (counted once) with an expired / expiring current document.
    const docs = active.length
      ? await col<DocumentRow>("documents")
          .find(
            { ownerType: "vehicle", ownerId: { $in: active }, isCurrent: 1, deletedAt: null, expiresOn: { $type: "string" } },
            { projection: { ownerId: 1, expiresOn: 1 } },
          )
          .toArray()
      : [];
    const expired = new Set(docs.filter((d) => d.expiresOn! < settings.today).map((d) => d.ownerId));
    const expiring = new Set(docs.filter((d) => d.expiresOn! >= settings.today && d.expiresOn! <= soon).map((d) => d.ownerId));
    const complete = new Set(await this.vehiclesWithAllRequired(active));
    return {
      total: rows.reduce((s2, r) => s2 + r.n, 0),
      byStatus,
      withoutGps: active.length - withGps.length,
      documentAlerts: {
        vehiclesWithExpired: expired.size,
        vehiclesExpiringSoon: expiring.size,
        vehiclesMissing: active.length - complete.size,
        vehiclesNeedingAttention: active.filter((id) => expired.has(id) || expiring.has(id) || !complete.has(id)).length,
      },
    };
  }

  async create(actor: AuthContext, input: VehicleInput): Promise<VehicleDetail> {
    const id = uuidv7();
    await tx(async () => {
      const settings = await tenantSettings();
      const registrationNumber = this.validRegistration(input.registrationNumber, settings.countryCode);
      await this.assertVendorUsable(input.vendorId);
      if (input.branchId) await assertBranchUsable(input.branchId);
      try {
        await col("vehicles").insertOne({
          id,
          tenantId: actor.tenantId!,
          vendorId: input.vendorId,
          branchId: input.branchId ?? null,
          registrationNumber,
          vehicleType: input.vehicleType,
          make: input.make ?? null,
          model: input.model ?? null,
          year: input.year ?? null,
          capacityTonnes: numeric(input.capacityTonnes ?? null, NUMERIC_SCALES.capacityTonnes),
          fuelType: input.fuelType ?? "diesel",
          tankCapacityLitres: numeric(input.tankCapacityLitres ?? null, NUMERIC_SCALES.tankCapacityLitres),
          chassisNumber: input.chassisNumber ?? null,
          engineNumber: input.engineNumber ?? null,
          ownership: input.ownership ?? "owned",
          purchaseDate: input.purchaseDate ?? null,
          purchasePrice: numeric(input.purchasePrice ?? null, NUMERIC_SCALES.purchasePrice),
          lessorName: input.lessorName ?? null,
          leaseStart: input.leaseStart ?? null,
          leaseEnd: input.leaseEnd ?? null,
          leaseMonthlyAmount: numeric(input.leaseMonthlyAmount ?? null, NUMERIC_SCALES.leaseMonthlyAmount),
          odometerKm: numeric(input.odometerKm ?? null, NUMERIC_SCALES.odometerKm),
          odometerUpdatedAt: input.odometerKm ? new Date() : null,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vehicle with registration ${registrationNumber} already exists.`);
        throw err;
      }
      await auditService.record({ action: "vehicle.created", entityType: "vehicle", entityId: id, after: { ...input, registrationNumber } });
      await eventsService.emit({
        type: "vehicle.created",
        aggregateType: "vehicle",
        aggregateId: id,
        vendorId: input.vendorId,
        payload: { vehicleId: id, registrationNumber, vendorId: input.vendorId, vehicleType: input.vehicleType },
      });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: VehicleUpdate): Promise<VehicleDetail> {
    const { version, vendorId, registrationNumber, ...fields } = input;
    await tx(async () => {
      const current = await this.lockVehicle(id);
      assertVersion(current, version);
      const settings = await tenantSettings();
      const patch = normalizeNumerics(definedOnly(fields) as Record<string, unknown>) as Partial<VehicleRow>;
      if (registrationNumber !== undefined) patch.registrationNumber = this.validRegistration(registrationNumber, settings.countryCode);
      if (fields.odometerKm !== undefined && fields.odometerKm !== current.odometerKm) patch.odometerUpdatedAt = new Date();
      if (fields.branchId) await assertBranchUsable(fields.branchId);

      const vendorChanged = vendorId !== undefined && vendorId !== current.vendorId;
      if (vendorChanged) {
        if (!actor.permissions.has("vehicle.assign")) throw Errors.forbidden("You cannot move vehicles between vendors.");
        await this.assertVendorUsable(vendorId);
        const assigned = await this.currentAssignment(id);
        if (assigned) throw Errors.conflict("End the current driver assignment before moving the vehicle to another vendor.");
        if (current.operationalStatus === "on_trip") throw Errors.conflict("The vehicle is on a trip. Complete the trip before moving it to another vendor.");
        patch.vendorId = vendorId;
      }

      try {
        await col("vehicles").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vehicle with registration ${patch.registrationNumber} already exists.`);
        throw err;
      }
      if (vendorChanged) await this.moveDevices(actor, id, vendorId);

      const diff = changes(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      await auditService.record({ action: vendorChanged ? "vehicle.vendor_changed" : "vehicle.updated", entityType: "vehicle", entityId: id, ...diff });
      await eventsService.emit({
        type: vendorChanged ? "vehicle.vendor_changed" : "vehicle.updated",
        aggregateType: "vehicle",
        aggregateId: id,
        vendorId: patch.vendorId ?? current.vendorId,
        payload: { vehicleId: id, changed: Object.keys(diff.after), ...(vendorChanged ? { fromVendorId: current.vendorId, toVendorId: vendorId } : {}) },
      });
    });
    return this.get(id);
  }

  /** Deactivate, archive or reactivate. Leaving active service ends the driver assignment. */
  async changeLifecycle(actor: AuthContext, id: string, input: { lifecycle: VehicleLifecycle; reason: string; version: number }): Promise<VehicleDetail> {
    await tx(async () => {
      const current = await this.lockVehicle(id);
      assertVersion(current, input.version);
      if (current.lifecycleStatus === input.lifecycle) return;
      if (current.operationalStatus === "on_trip" && input.lifecycle !== "active") {
        throw Errors.conflict("The vehicle is on a trip. Complete or reassign the trip first.");
      }
      const now = new Date();
      let operational: VehicleOperational = current.operationalStatus as VehicleOperational;
      if (input.lifecycle !== "active") {
        await this.endCurrentAssignment(actor, id, now, `Vehicle ${input.lifecycle}: ${input.reason}`);
        operational = current.operationalStatus === "maintenance" ? "maintenance" : "available";
      }
      if (input.lifecycle === "archived") await this.removeAllDevices(actor, id, now, `Vehicle archived: ${input.reason}`);

      await col("vehicles").updateOne(
        { _id: id },
        { $set: { lifecycleStatus: input.lifecycle, operationalStatus: operational, updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({
        action: "vehicle.status_changed",
        entityType: "vehicle",
        entityId: id,
        before: { lifecycle: current.lifecycleStatus },
        after: { lifecycle: input.lifecycle, reason: input.reason },
      });
      await eventsService.emit({
        type: "vehicle.status_changed",
        aggregateType: "vehicle",
        aggregateId: id,
        vendorId: current.vendorId,
        payload: { vehicleId: id, from: current.lifecycleStatus, to: input.lifecycle, reason: input.reason },
      });
    });
    return this.get(id);
  }

  /** Assign a driver, replacing the vehicle's current driver and the driver's current vehicle. */
  async assignDriver(actor: AuthContext, vehicleId: string, input: AssignDriverRequest): Promise<VehicleDetail> {
    await tx(async () => {
      const vehicle = await this.lockVehicle(vehicleId);
      if (vehicle.lifecycleStatus !== "active") throw Errors.conflict("Only active vehicles can be assigned a driver.");
      const driver = found(await col<DriverRow>("drivers").findOne({ _id: input.driverId, deletedAt: null }), "Driver");
      if (driver.vendorId !== vehicle.vendorId) {
        throw Errors.validation([{ path: "driverId", message: "The driver must belong to the same vendor as the vehicle" }]);
      }
      if (driver.status !== "active") throw Errors.validation([{ path: "driverId", message: "The driver is not active" }]);
      const settings = await tenantSettings();
      if (driver.licenseExpiry < settings.today) {
        throw Errors.validation([{ path: "driverId", message: `${driver.name}'s driving licence expired on ${driver.licenseExpiry}` }]);
      }

      const now = new Date();
      const startsAt = input.startsAt ? new Date(input.startsAt) : now;
      if (startsAt.getTime() > now.getTime() + 60_000) throw Errors.validation([{ path: "startsAt", message: "Assignments cannot start in the future" }]);

      const currentVehicle = await this.currentAssignment(vehicleId);
      if (currentVehicle?.driverId === driver.id) return; // already assigned
      for (const open of [currentVehicle, await this.currentDriverAssignment(driver.id)]) {
        if (!open) continue;
        if (open.startsAt >= startsAt) {
          throw Errors.validation([{ path: "startsAt", message: "The start must be after the current assignment began" }]);
        }
        await col("vehicle_driver_assignments").updateOne({ _id: open.id }, { $set: { endsAt: startsAt, endedBy: actor.userId }, $inc: bumpVersion });
        if (open.vehicleId !== vehicleId) await this.setOperational(open.vehicleId, "available", "assigned");
      }

      // vda_vehicle_no_overlap / vda_driver_no_overlap (exclusion constraints over the whole tenant).
      const overlap = "This assignment overlaps an existing one for the vehicle or the driver.";
      if (await this.overlapping(actor.tenantId!, { vehicleId }, startsAt)) throw Errors.conflict(overlap);
      if (await this.overlapping(actor.tenantId!, { driverId: driver.id }, startsAt)) throw Errors.conflict(overlap);
      const assignmentId = uuidv7();
      try {
        await col("vehicle_driver_assignments").insertOne({
          id: assignmentId,
          tenantId: actor.tenantId!,
          vendorId: vehicle.vendorId,
          vehicleId,
          driverId: driver.id,
          startsAt,
          reason: input.reason ?? null,
          assignedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(overlap);
        throw err;
      }
      await this.setOperational(vehicleId, "assigned", "available");
      await col("vehicles").updateOne({ _id: vehicleId }, { $set: { updatedBy: actor.userId }, $inc: bumpVersion });

      const payload = { vehicleId, driverId: driver.id, previousDriverId: currentVehicle?.driverId ?? null, startsAt: startsAt.toISOString() };
      await auditService.record({ action: "vehicle.driver_assigned", entityType: "vehicle", entityId: vehicleId, after: payload });
      await eventsService.emit({ type: "vehicle.driver_assigned", aggregateType: "vehicle", aggregateId: vehicleId, vendorId: vehicle.vendorId, payload });
    });
    return this.get(vehicleId);
  }

  async unassignDriver(actor: AuthContext, vehicleId: string, reason: string | null): Promise<VehicleDetail> {
    await tx(async () => {
      const vehicle = await this.lockVehicle(vehicleId);
      if (vehicle.operationalStatus === "on_trip") throw Errors.conflict("The vehicle is on a trip. Complete or reassign the trip first.");
      const ended = await this.endCurrentAssignment(actor, vehicleId, new Date(), reason);
      if (!ended) throw Errors.conflict("The vehicle has no assigned driver.");
      await col("vehicles").updateOne({ _id: vehicleId }, { $set: { updatedBy: actor.userId }, $inc: bumpVersion });
    });
    return this.get(vehicleId);
  }

  async assignmentHistory(filter: { vehicleId?: string; driverId?: string }): Promise<AssignmentItem[]> {
    const where: Filter<AssignmentRow> = {};
    if (filter.vehicleId) where.vehicleId = filter.vehicleId;
    if (filter.driverId) where.driverId = filter.driverId;
    const rows = await col<AssignmentRow>("vehicle_driver_assignments").find(where, { sort: { startsAt: -1 } }).toArray();
    if (!rows.length) return [];
    // INNER JOIN vehicles, INNER JOIN drivers (both under the caller's scope), LEFT JOIN users.
    const vehicles = await col<VehicleRow>("vehicles")
      .find({ _id: { $in: [...new Set(rows.map((r) => r.vehicleId))] } }, { projection: { registrationNumber: 1 } })
      .toArray();
    const drivers = await col<DriverRow>("drivers")
      .find({ _id: { $in: [...new Set(rows.map((r) => r.driverId))] } }, { projection: { name: 1 } })
      .toArray();
    const userIds = [...new Set(rows.map((r) => r.assignedBy).filter((u): u is string => !!u))];
    const users = userIds.length ? await sys<Doc>("users").find({ _id: { $in: userIds } }, { projection: { name: 1 } }).toArray() : [];
    const reg = new Map(vehicles.map((v) => [v._id, v.registrationNumber]));
    const names = new Map(drivers.map((d) => [d._id, d.name]));
    const userNames = new Map(users.map((u) => [u._id, u.name as string]));
    return rows
      .filter((a) => reg.has(a.vehicleId) && names.has(a.driverId))
      .slice(0, 100)
      .map((a) => ({
        id: a.id,
        vehicle: { id: a.vehicleId, registrationNumber: reg.get(a.vehicleId)! },
        driver: { id: a.driverId, name: names.get(a.driverId)! },
        startsAt: a.startsAt.toISOString(),
        endsAt: a.endsAt?.toISOString() ?? null,
        reason: a.reason,
        assignedBy: (a.assignedBy && userNames.get(a.assignedBy)) ?? null,
      }));
  }

  // ── internals ──────────────────────────────────────────────────────────

  private validRegistration(raw: string, countryCode: string): string {
    const normalized = normalizeRegistration(raw);
    const error = registrationError(normalized, countryCode);
    if (error) throw Errors.validation([{ path: "registrationNumber", message: error }]);
    return normalized;
  }

  private async assertVendorUsable(vendorId: string): Promise<void> {
    const vendor = await col<VendorRow>("vendors").findOne({ _id: vendorId, deletedAt: null }, { projection: { status: 1 } });
    if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
    if (vendor.status !== "active") throw Errors.validation([{ path: "vendorId", message: "The vendor is inactive" }]);
  }

  /** SELECT … FOR UPDATE: inside tx() the read joins the transaction; concurrent writers conflict and retry. */
  private async lockVehicle(id: string): Promise<VehicleRow> {
    return found(await col<VehicleRow>("vehicles").findOne({ _id: id, deletedAt: null }), "Vehicle");
  }

  private async currentAssignment(vehicleId: string) {
    return col<AssignmentRow>("vehicle_driver_assignments").findOne({ vehicleId, endsAt: null });
  }

  private async currentDriverAssignment(driverId: string) {
    return col<AssignmentRow>("vehicle_driver_assignments").findOne({ driverId, endsAt: null });
  }

  /** An assignment [startsAt, ∞) overlaps any row of the same vehicle/driver that is open or ends after startsAt. */
  private async overlapping(tenantId: string, key: { vehicleId: string } | { driverId: string }, startsAt: Date): Promise<boolean> {
    // The exclusion constraint applied to the whole tenant, regardless of the caller's vendor scope.
    const clash = await sys<AssignmentRow>("vehicle_driver_assignments").findOne({
      tenantId,
      ...key,
      $or: [{ endsAt: null }, { endsAt: { $gt: startsAt } }],
    } as Filter<AssignmentRow>);
    return !!clash;
  }

  /** End the open driver assignment of a vehicle, if any. Returns whether one was ended. */
  async endCurrentAssignment(actor: AuthContext, vehicleId: string, at: Date, reason: string | null): Promise<boolean> {
    return tx(async () => {
      const open = await this.currentAssignment(vehicleId);
      if (!open) return false;
      const endsAt = at > open.startsAt ? at : new Date(open.startsAt.getTime() + 1000);
      await col("vehicle_driver_assignments").updateOne(
        { _id: open.id },
        { $set: { endsAt, endedBy: actor.userId, reason: reason ?? open.reason }, $inc: bumpVersion },
      );
      await this.setOperational(vehicleId, "available", "assigned");
      const payload = { vehicleId, driverId: open.driverId, endedAt: endsAt.toISOString(), reason };
      await auditService.record({ action: "vehicle.driver_unassigned", entityType: "vehicle", entityId: vehicleId, after: payload });
      await eventsService.emit({ type: "vehicle.driver_unassigned", aggregateType: "vehicle", aggregateId: vehicleId, vendorId: open.vendorId, payload });
      return true;
    });
  }

  /** Change operational status only when it currently equals `from` (never overrides trips/maintenance). */
  private async setOperational(vehicleId: string, to: VehicleOperational, from: VehicleOperational): Promise<void> {
    await col("vehicles").updateOne({ _id: vehicleId, operationalStatus: from }, { $set: { operationalStatus: to } });
  }

  /** Re-home installed devices under the new vendor: close the old assignment, open a new one. */
  private async moveDevices(actor: AuthContext, vehicleId: string, newVendorId: string): Promise<void> {
    const now = new Date();
    const open = await col<DeviceAssignmentRow>("device_assignments").find({ vehicleId, endsAt: null }).toArray();
    for (const a of open) {
      await col("device_assignments").updateOne({ _id: a.id }, { $set: { endsAt: now, endedBy: actor.userId, reason: "Vehicle moved to another vendor" } });
      await col("devices").updateOne({ _id: a.deviceId }, { $set: { vendorId: newVendorId }, $inc: bumpVersion });
      await col("device_assignments").insertOne({
        id: uuidv7(),
        tenantId: actor.tenantId!,
        vendorId: newVendorId,
        deviceId: a.deviceId,
        deviceKind: a.deviceKind,
        vehicleId,
        startsAt: new Date(now.getTime() + 1),
        reason: "Vehicle moved to another vendor",
        assignedBy: actor.userId,
      });
    }
  }

  private async removeAllDevices(actor: AuthContext, vehicleId: string, at: Date, reason: string): Promise<void> {
    const open = await col<DeviceAssignmentRow>("device_assignments").find({ vehicleId, endsAt: null }).toArray();
    for (const a of open) {
      await col("device_assignments").updateOne({ _id: a.id }, { $set: { endsAt: at, endedBy: actor.userId, reason } });
      await col("devices").updateOne({ _id: a.deviceId }, { $set: { status: "in_stock", vendorId: null }, $inc: bumpVersion });
    }
  }

  private async load(id: string): Promise<VehicleDetail> {
    return found((await this.loadMany([id]))[0], "Vehicle");
  }

  /** Full details of the given vehicles that the caller can see (missing ids are omitted). */
  async loadMany(ids: string[]): Promise<VehicleDetail[]> {
    if (!ids.length) return [];
    const rows = await this.joinNames(await col<VehicleRow>("vehicles").find({ _id: { $in: ids }, deletedAt: null }).toArray());
    if (!rows.length) return [];
    const bases = await this.enrich(rows);
    const open = await col<DeviceAssignmentRow>("device_assignments").find({ vehicleId: { $in: rows.map((r) => r.v.id) }, endsAt: null }).toArray();
    const devs = open.length ? await col<DeviceRow>("devices").find({ _id: { $in: open.map((a) => a.deviceId) } }).toArray() : [];
    const deviceRows = open.flatMap((a) => {
      const d = devs.find((x) => x._id === a.deviceId);
      return d ? [{ a, d }] : [];
    });
    return rows.map((row, i) => {
      const v = row.v;
      const device = (kind: string) => {
        const d = deviceRows.find((r) => r.a.vehicleId === v.id && r.a.deviceKind === kind);
        return d ? { id: d.d.id, provider: d.d.provider, identifier: d.d.identifier, since: d.a.startsAt.toISOString() } : null;
      };
      return {
        ...bases[i]!,
        year: v.year,
        capacityTonnes: v.capacityTonnes,
        fuelType: v.fuelType as VehicleDetail["fuelType"],
        tankCapacityLitres: v.tankCapacityLitres,
        chassisNumber: v.chassisNumber,
        engineNumber: v.engineNumber,
        ownership: v.ownership as VehicleDetail["ownership"],
        purchaseDate: v.purchaseDate,
        purchasePrice: v.purchasePrice,
        lessorName: v.lessorName,
        leaseStart: v.leaseStart,
        leaseEnd: v.leaseEnd,
        leaseMonthlyAmount: v.leaseMonthlyAmount,
        odometerUpdatedAt: v.odometerUpdatedAt?.toISOString() ?? null,
        notes: v.notes,
        gpsDevice: device("gps"),
        fuelSensor: device("fuel_sensor"),
        createdAt: v.createdAt.toISOString(),
        updatedAt: v.updatedAt.toISOString(),
        version: v.version,
      };
    });
  }

  /** INNER JOIN vendors, LEFT JOIN branches: vendor and branch names for a set of vehicles. */
  private async joinNames(vehicles: VehicleRow[]): Promise<JoinedVehicle[]> {
    if (!vehicles.length) return [];
    const vendorIds = [...new Set(vehicles.map((v) => v.vendorId))];
    const branchIds = [...new Set(vehicles.map((v) => v.branchId).filter((b): b is string => !!b))];
    const vendors = await col<VendorRow>("vendors").find({ _id: { $in: vendorIds } }, { projection: { name: 1 } }).toArray();
    const branches = branchIds.length ? await col<BranchRow>("branches").find({ _id: { $in: branchIds } }, { projection: { name: 1 } }).toArray() : [];
    const vendorName = new Map(vendors.map((v) => [v._id, v.name]));
    const branchName = new Map(branches.map((b) => [b._id, b.name]));
    return vehicles.filter((v) => vendorName.has(v.vendorId)).map((v) => ({ v, vendorName: vendorName.get(v.vendorId)!, branchName: (v.branchId && branchName.get(v.branchId)) || null }));
  }

  /** Vehicles (of `among`, or all) that have every required document type on file. */
  private async vehiclesWithAllRequired(among?: string[]): Promise<string[]> {
    const required = REQUIRED_DOCUMENTS.vehicle ?? [];
    if (!required.length) return among ?? ((await col("vehicles").distinct("_id", { deletedAt: null })) as string[]);
    const rows = await col("documents").aggregate<{ _id: string; n: number }>([
      { $match: { ownerType: "vehicle", isCurrent: 1, deletedAt: null, docType: { $in: [...required] }, ...(among ? { ownerId: { $in: among } } : {}) } },
      { $group: { _id: "$ownerId", types: { $addToSet: "$docType" } } },
      { $project: { n: { $size: "$types" } } },
    ]);
    return rows.filter((r) => r.n >= required.length).map((r) => String(r._id));
  }

  /** Vehicles with an open (endsAt null) row in an assignment collection matching `filter`. */
  private async vehiclesWithOpen(collection: "vehicle_driver_assignments" | "device_assignments", filter: Filter<Doc>): Promise<string[]> {
    return col(collection).distinct("vehicleId", { ...filter, endsAt: null }) as Promise<string[]>;
  }

  /** The current trip per vehicle: the one under way, else the earliest planned load (same rule as the board). */
  private async currentTrips(ids: string[]): Promise<Map<string, NonNullable<VehicleListItem["currentTrip"]>>> {
    const trips = await col<CurrentTripRow>("trips")
      .find(
        { vehicleId: { $in: ids }, deletedAt: null, status: { $in: OPEN_TRIP } },
        { sort: { plannedDepartureAt: 1 }, projection: { vehicleId: 1, driverId: 1, code: 1, lrNumber: 1, status: 1, heldFromStatus: 1 } },
      )
      .toArray();
    const underway = (t: CurrentTripRow) => UNDERWAY_TRIP.includes((t.status === "on_hold" ? t.heldFromStatus : t.status) ?? "");
    const byVehicle = new Map<string, CurrentTripRow>();
    for (const t of trips) {
      const current = byVehicle.get(t.vehicleId);
      if (!current || (underway(t) && !underway(current))) byVehicle.set(t.vehicleId, t);
    }
    const driverIds = [...new Set([...byVehicle.values()].map((t) => t.driverId).filter((d): d is string => !!d))];
    const drivers = driverIds.length ? await col<DriverRow>("drivers").find({ _id: { $in: driverIds } }, { projection: { name: 1 } }).toArray() : [];
    const driverName = new Map(drivers.map((d) => [d._id, d.name]));
    return new Map(
      [...byVehicle].map(([vehicleId, t]) => [
        vehicleId,
        {
          id: t._id,
          code: t.code,
          lrNumber: t.lrNumber ?? null,
          status: t.status,
          driver: t.driverId && driverName.has(t.driverId) ? { id: t.driverId, name: driverName.get(t.driverId)! } : null,
        },
      ]),
    );
  }

  /** Add current driver, current trip, device flags and document alerts to a page of vehicles (a few queries, not N). */
  private async enrich(rows: JoinedVehicle[]): Promise<VehicleListItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.v.id);
    const settings = await tenantSettings();
    const soon = addDays(settings.today, EXPIRING_SOON_DAYS);

    const open = await col<AssignmentRow>("vehicle_driver_assignments").find({ vehicleId: { $in: ids }, endsAt: null }).toArray();
    const driverRows = open.length
      ? await col<DriverRow>("drivers").find({ _id: { $in: open.map((a) => a.driverId) } }, { projection: { name: 1 } }).toArray()
      : [];
    const assignments = open.flatMap((a) => {
      const d = driverRows.find((x) => x._id === a.driverId);
      return d ? [{ vehicleId: a.vehicleId, driverId: d._id, driverName: d.name }] : [];
    });
    const deviceKinds = await col<DeviceAssignmentRow>("device_assignments")
      .find({ vehicleId: { $in: ids }, endsAt: null }, { projection: { vehicleId: 1, deviceKind: 1 } })
      .toArray();
    const docs = await col<DocumentRow>("documents")
      .find(
        { ownerType: "vehicle", ownerId: { $in: ids }, isCurrent: 1, deletedAt: null, expiresOn: { $lte: soon } },
        { projection: { ownerId: 1, expiresOn: 1 } },
      )
      .toArray();
    const required = REQUIRED_DOCUMENTS.vehicle ?? [];
    const present = await col<DocumentRow>("documents")
      .find({ ownerType: "vehicle", ownerId: { $in: ids }, isCurrent: 1, deletedAt: null, docType: { $in: [...required] } }, { projection: { ownerId: 1, docType: 1 } })
      .toArray();
    const states = await col<Doc>("vehicle_states")
      .find({ vehicleId: { $in: ids } }, { projection: { vehicleId: 1, connectivity: 1, motion: 1 } })
      .toArray();
    const trips = await this.currentTrips(ids);

    return rows.map(({ v, vendorName, branchName }) => {
      const a = assignments.find((x) => x.vehicleId === v.id);
      const own = docs.filter((d) => d.ownerId === v.id);
      const state = states.find((x) => x.vehicleId === v.id) as StateRow | undefined;
      return {
        id: v.id,
        registrationNumber: v.registrationNumber,
        vehicleType: v.vehicleType as VehicleListItem["vehicleType"],
        make: v.make,
        model: v.model,
        vendor: { id: v.vendorId, name: vendorName },
        branch: v.branchId && branchName ? { id: v.branchId, name: branchName } : null,
        driver: a ? { id: a.driverId, name: a.driverName } : null,
        lifecycleStatus: v.lifecycleStatus as VehicleListItem["lifecycleStatus"],
        operationalStatus: v.operationalStatus as VehicleListItem["operationalStatus"],
        displayStatus: vehicleDisplayStatus({
          lifecycle: v.lifecycleStatus as VehicleLifecycle,
          operational: v.operationalStatus as VehicleOperational,
          telemetry: telemetryOf(state),
        }),
        odometerKm: v.odometerKm,
        hasGps: deviceKinds.some((d) => d.vehicleId === v.id && d.deviceKind === "gps"),
        hasFuelSensor: deviceKinds.some((d) => d.vehicleId === v.id && d.deviceKind === "fuel_sensor"),
        documentAlerts: {
          expired: own.filter((d) => d.expiresOn! < settings.today).length,
          expiringSoon: own.filter((d) => d.expiresOn! >= settings.today && d.expiresOn! <= soon).length,
          missing: required.length - new Set(present.filter((d) => d.ownerId === v.id).map((d) => d.docType)).size,
        },
        currentTrip: trips.get(v.id) ?? null,
      };
    });
  }
}

export const vehiclesService = new VehiclesService();

/** The branch must exist in the tenant and be active. */
export async function assertBranchUsable(branchId: string): Promise<void> {
  const branch = await col<BranchRow>("branches").findOne({ _id: branchId, deletedAt: null }, { projection: { status: 1 } });
  if (!branch) throw Errors.validation([{ path: "branchId", message: "Choose an existing branch" }]);
  if (branch.status !== "active") throw Errors.validation([{ path: "branchId", message: "The branch is inactive" }]);
}
