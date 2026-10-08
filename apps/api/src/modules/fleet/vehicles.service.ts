import { Injectable } from "@nestjs/common";
import type {
  VehicleStats,
  AssignDriverRequest,
  AssignmentItem,
  Page,
  VehicleDetail,
  VehicleInput,
  VehicleListItem,
  VehicleListQuery,
  VehicleUpdate,
} from "@vms/contracts";
import { branches, deviceAssignments, devices, documents, drivers, type Transaction, users, vehicleDriverAssignments, vehicleStates, vehicles, vendors } from "@vms/db";
import {
  EXPIRING_SOON_DAYS,
  normalizeRegistration,
  registrationError,
  uuidv7,
  vehicleDisplayStatus,
  type VehicleLifecycle,
  type VehicleOperational,
} from "@vms/domain";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isExclusionViolation, isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeTerm } from "../../common/query";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

type VehicleRow = typeof vehicles.$inferSelect;

type Telemetry = "running" | "idle" | "offline" | null;

/** Telemetry as the display status uses it (null without GPS). */
function telemetryOf(state: { connectivity: string; motion: string } | null | undefined): Telemetry {
  if (!state) return null;
  if (state.connectivity === "offline") return "offline";
  return state.motion === "moving" ? "running" : "idle";
}

/** SQL condition for a display status, mirroring vehicleDisplayStatus() (vehicle_states is left-joined). */
function displayStatusFilter(status: NonNullable<VehicleListQuery["status"]>): SQL {
  const active = eq(vehicles.lifecycleStatus, "active");
  const notOffline = sql`coalesce(${vehicleStates.connectivity}, 'online') <> 'offline'`;
  switch (status) {
    case "inactive":
      return ne(vehicles.lifecycleStatus, "active");
    case "maintenance":
      return and(active, eq(vehicles.operationalStatus, "maintenance"))!;
    case "offline":
      return and(active, ne(vehicles.operationalStatus, "maintenance"), eq(vehicleStates.connectivity, "offline"))!;
    case "running":
      return and(active, eq(vehicles.operationalStatus, "on_trip"), notOffline, sql`coalesce(${vehicleStates.motion}, 'moving') = 'moving'`)!;
    case "idle":
      return and(active, eq(vehicles.operationalStatus, "on_trip"), notOffline, sql`${vehicleStates.motion} in ('idle', 'stopped')`)!;
    case "assigned":
      return and(active, eq(vehicles.operationalStatus, "assigned"), notOffline)!;
    case "available":
      return and(active, eq(vehicles.operationalStatus, "available"), notOffline)!;
  }
}

@Injectable()
export class VehiclesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(query: VehicleListQuery & { limit: number }): Promise<Page<VehicleListItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(vehicles.deletedAt)];
      if (query.search) {
        const normalized = normalizeRegistration(query.search);
        filters.push(
          or(
            ilike(vehicles.registrationNumber, likeTerm(normalized)),
            ilike(vehicles.make, likeTerm(query.search)),
            ilike(vehicles.model, likeTerm(query.search)),
          )!,
        );
      }
      if (query.vendorId) filters.push(eq(vehicles.vendorId, query.vendorId));
      if (query.branchId) filters.push(eq(vehicles.branchId, query.branchId));
      if (query.vehicleType) filters.push(eq(vehicles.vehicleType, query.vehicleType));
      if (query.lifecycle) filters.push(eq(vehicles.lifecycleStatus, query.lifecycle));
      else filters.push(ne(vehicles.lifecycleStatus, "archived"));
      if (query.status) filters.push(displayStatusFilter(query.status));
      if (query.cursor) filters.push(gt(vehicles.registrationNumber, query.cursor));

      const rows = await tx
        .select({ v: vehicles, vendorName: vendors.name, branchName: branches.name })
        .from(vehicles)
        .innerJoin(vendors, eq(vendors.id, vehicles.vendorId))
        .leftJoin(branches, eq(branches.id, vehicles.branchId))
        .leftJoin(vehicleStates, eq(vehicleStates.vehicleId, vehicles.id))
        .where(and(...filters))
        .orderBy(asc(vehicles.registrationNumber))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const items = await this.enrich(tx, page);
      return { items, nextCursor: rows.length > query.limit ? page[page.length - 1]!.v.registrationNumber : null };
    });
  }

  get(id: string): Promise<VehicleDetail> {
    return this.db.tx((tx) => this.load(tx, id));
  }

  /** Counts by display status and document alerts, within the caller's scope. */
  stats(): Promise<VehicleStats> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
      const rows = await tx
        .select({
          lifecycle: vehicles.lifecycleStatus,
          operational: vehicles.operationalStatus,
          connectivity: vehicleStates.connectivity,
          motion: vehicleStates.motion,
          n: sql<number>`count(*)::int`,
        })
        .from(vehicles)
        .leftJoin(vehicleStates, eq(vehicleStates.vehicleId, vehicles.id))
        .where(and(isNull(vehicles.deletedAt), ne(vehicles.lifecycleStatus, "archived")))
        .groupBy(vehicles.lifecycleStatus, vehicles.operationalStatus, vehicleStates.connectivity, vehicleStates.motion);
      const byStatus: VehicleStats["byStatus"] = { available: 0, assigned: 0, running: 0, idle: 0, maintenance: 0, offline: 0, inactive: 0 };
      for (const r of rows) {
        const telemetry = telemetryOf(r.connectivity && r.motion ? { connectivity: r.connectivity, motion: r.motion } : null);
        byStatus[vehicleDisplayStatus({ lifecycle: r.lifecycle as VehicleLifecycle, operational: r.operational as VehicleOperational, telemetry })] += r.n;
      }
      const [noGps] = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from ${vehicles} v
        where v.deleted_at is null and v.lifecycle_status = 'active'
          and not exists (select 1 from ${deviceAssignments} a where a.vehicle_id = v.id and a.device_kind = 'gps' and a.ends_at is null)`).then((r) => r.rows);
      const [alerts] = await tx.execute<{ expired: number; soon: number }>(sql`
        select count(distinct d.owner_id) filter (where d.expires_on < ${settings.today})::int as expired,
               count(distinct d.owner_id) filter (where d.expires_on >= ${settings.today} and d.expires_on <= ${soon})::int as soon
        from ${documents} d join ${vehicles} v on v.id = d.owner_id
        where d.owner_type = 'vehicle' and d.is_current = 1 and d.deleted_at is null
          and v.deleted_at is null and v.lifecycle_status = 'active'`).then((r) => r.rows);
      return {
        total: rows.reduce((s2, r) => s2 + r.n, 0),
        byStatus,
        withoutGps: Number(noGps?.n ?? 0),
        documentAlerts: { vehiclesWithExpired: Number(alerts?.expired ?? 0), vehiclesExpiringSoon: Number(alerts?.soon ?? 0) },
      };
    });
  }

  async create(actor: AuthContext, input: VehicleInput): Promise<VehicleDetail> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const registrationNumber = this.validRegistration(input.registrationNumber, settings.countryCode);
      await this.assertVendorUsable(tx, input.vendorId);
      if (input.branchId) await assertBranchUsable(tx, input.branchId);
      try {
        await tx.insert(vehicles).values({
          id,
          tenantId: actor.tenantId!,
          vendorId: input.vendorId,
          branchId: input.branchId ?? null,
          registrationNumber,
          vehicleType: input.vehicleType,
          make: input.make ?? null,
          model: input.model ?? null,
          year: input.year ?? null,
          capacityTonnes: input.capacityTonnes ?? null,
          fuelType: input.fuelType ?? "diesel",
          tankCapacityLitres: input.tankCapacityLitres ?? null,
          chassisNumber: input.chassisNumber ?? null,
          engineNumber: input.engineNumber ?? null,
          ownership: input.ownership ?? "owned",
          purchaseDate: input.purchaseDate ?? null,
          purchasePrice: input.purchasePrice ?? null,
          lessorName: input.lessorName ?? null,
          leaseStart: input.leaseStart ?? null,
          leaseEnd: input.leaseEnd ?? null,
          leaseMonthlyAmount: input.leaseMonthlyAmount ?? null,
          odometerKm: input.odometerKm ?? null,
          odometerUpdatedAt: input.odometerKm ? new Date() : null,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vehicle with registration ${registrationNumber} already exists.`);
        throw err;
      }
      await this.audit.record(tx, { action: "vehicle.created", entityType: "vehicle", entityId: id, after: { ...input, registrationNumber } });
      await this.events.emit(tx, {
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
    await this.db.tx(async (tx) => {
      const current = await this.lockVehicle(tx, id);
      assertVersion(current, version);
      const settings = await tenantSettings(tx);
      const patch: Partial<VehicleRow> = definedOnly(fields) as Partial<VehicleRow>;
      if (registrationNumber !== undefined) patch.registrationNumber = this.validRegistration(registrationNumber, settings.countryCode);
      if (fields.odometerKm !== undefined && fields.odometerKm !== current.odometerKm) patch.odometerUpdatedAt = new Date();
      if (fields.branchId) await assertBranchUsable(tx, fields.branchId);

      const vendorChanged = vendorId !== undefined && vendorId !== current.vendorId;
      if (vendorChanged) {
        if (!actor.permissions.has("vehicle.assign")) throw Errors.forbidden("You cannot move vehicles between vendors.");
        await this.assertVendorUsable(tx, vendorId);
        const assigned = await this.currentAssignment(tx, id);
        if (assigned) throw Errors.conflict("End the current driver assignment before moving the vehicle to another vendor.");
        if (current.operationalStatus === "on_trip") throw Errors.conflict("The vehicle is on a trip. Complete the trip before moving it to another vendor.");
        patch.vendorId = vendorId;
      }

      try {
        await tx
          .update(vehicles)
          .set({ ...patch, updatedBy: actor.userId, version: bumpVersion(vehicles.version) })
          .where(eq(vehicles.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`A vehicle with registration ${patch.registrationNumber} already exists.`);
        throw err;
      }
      if (vendorChanged) await this.moveDevices(tx, actor, id, vendorId);

      const diff = changes(current as unknown as Record<string, unknown>, patch as Record<string, unknown>);
      await this.audit.record(tx, { action: vendorChanged ? "vehicle.vendor_changed" : "vehicle.updated", entityType: "vehicle", entityId: id, ...diff });
      await this.events.emit(tx, {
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
    await this.db.tx(async (tx) => {
      const current = await this.lockVehicle(tx, id);
      assertVersion(current, input.version);
      if (current.lifecycleStatus === input.lifecycle) return;
      if (current.operationalStatus === "on_trip" && input.lifecycle !== "active") {
        throw Errors.conflict("The vehicle is on a trip. Complete or reassign the trip first.");
      }
      const now = new Date();
      let operational: VehicleOperational = current.operationalStatus as VehicleOperational;
      if (input.lifecycle !== "active") {
        await this.endCurrentAssignment(tx, actor, id, now, `Vehicle ${input.lifecycle}: ${input.reason}`);
        operational = current.operationalStatus === "maintenance" ? "maintenance" : "available";
      }
      if (input.lifecycle === "archived") await this.removeAllDevices(tx, actor, id, now, `Vehicle archived: ${input.reason}`);

      await tx
        .update(vehicles)
        .set({ lifecycleStatus: input.lifecycle, operationalStatus: operational, updatedBy: actor.userId, version: bumpVersion(vehicles.version) })
        .where(eq(vehicles.id, id));
      await this.audit.record(tx, {
        action: "vehicle.status_changed",
        entityType: "vehicle",
        entityId: id,
        before: { lifecycle: current.lifecycleStatus },
        after: { lifecycle: input.lifecycle, reason: input.reason },
      });
      await this.events.emit(tx, {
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
    await this.db.tx(async (tx) => {
      const vehicle = await this.lockVehicle(tx, vehicleId);
      if (vehicle.lifecycleStatus !== "active") throw Errors.conflict("Only active vehicles can be assigned a driver.");
      const driver = found(
        (await tx.select().from(drivers).where(and(eq(drivers.id, input.driverId), isNull(drivers.deletedAt))).for("update"))[0],
        "Driver",
      );
      if (driver.vendorId !== vehicle.vendorId) {
        throw Errors.validation([{ path: "driverId", message: "The driver must belong to the same vendor as the vehicle" }]);
      }
      if (driver.status !== "active") throw Errors.validation([{ path: "driverId", message: "The driver is not active" }]);
      const settings = await tenantSettings(tx);
      if (driver.licenseExpiry < settings.today) {
        throw Errors.validation([{ path: "driverId", message: `${driver.name}'s driving licence expired on ${driver.licenseExpiry}` }]);
      }

      const now = new Date();
      const startsAt = input.startsAt ? new Date(input.startsAt) : now;
      if (startsAt.getTime() > now.getTime() + 60_000) throw Errors.validation([{ path: "startsAt", message: "Assignments cannot start in the future" }]);

      const currentVehicle = await this.currentAssignment(tx, vehicleId);
      if (currentVehicle?.driverId === driver.id) return; // already assigned
      for (const open of [currentVehicle, await this.currentDriverAssignment(tx, driver.id)]) {
        if (!open) continue;
        if (open.startsAt >= startsAt) {
          throw Errors.validation([{ path: "startsAt", message: "The start must be after the current assignment began" }]);
        }
        await tx
          .update(vehicleDriverAssignments)
          .set({ endsAt: startsAt, endedBy: actor.userId, version: bumpVersion(vehicleDriverAssignments.version) })
          .where(eq(vehicleDriverAssignments.id, open.id));
        if (open.vehicleId !== vehicleId) await this.setOperational(tx, open.vehicleId, "available", "assigned");
      }

      const assignmentId = uuidv7();
      try {
        await tx.insert(vehicleDriverAssignments).values({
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
        if (isExclusionViolation(err)) throw Errors.conflict("This assignment overlaps an existing one for the vehicle or the driver.");
        throw err;
      }
      await this.setOperational(tx, vehicleId, "assigned", "available");
      await tx.update(vehicles).set({ version: bumpVersion(vehicles.version), updatedBy: actor.userId }).where(eq(vehicles.id, vehicleId));

      const payload = { vehicleId, driverId: driver.id, previousDriverId: currentVehicle?.driverId ?? null, startsAt: startsAt.toISOString() };
      await this.audit.record(tx, { action: "vehicle.driver_assigned", entityType: "vehicle", entityId: vehicleId, after: payload });
      await this.events.emit(tx, { type: "vehicle.driver_assigned", aggregateType: "vehicle", aggregateId: vehicleId, vendorId: vehicle.vendorId, payload });
    });
    return this.get(vehicleId);
  }

  async unassignDriver(actor: AuthContext, vehicleId: string, reason: string | null): Promise<VehicleDetail> {
    await this.db.tx(async (tx) => {
      const vehicle = await this.lockVehicle(tx, vehicleId);
      if (vehicle.operationalStatus === "on_trip") throw Errors.conflict("The vehicle is on a trip. Complete or reassign the trip first.");
      const ended = await this.endCurrentAssignment(tx, actor, vehicleId, new Date(), reason);
      if (!ended) throw Errors.conflict("The vehicle has no assigned driver.");
      await tx.update(vehicles).set({ version: bumpVersion(vehicles.version), updatedBy: actor.userId }).where(eq(vehicles.id, vehicleId));
    });
    return this.get(vehicleId);
  }

  assignmentHistory(filter: { vehicleId?: string; driverId?: string }): Promise<AssignmentItem[]> {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({
          a: vehicleDriverAssignments,
          registrationNumber: vehicles.registrationNumber,
          driverName: drivers.name,
          assignedByName: users.name,
        })
        .from(vehicleDriverAssignments)
        .innerJoin(vehicles, eq(vehicles.id, vehicleDriverAssignments.vehicleId))
        .innerJoin(drivers, eq(drivers.id, vehicleDriverAssignments.driverId))
        .leftJoin(users, eq(users.id, vehicleDriverAssignments.assignedBy))
        .where(
          and(
            filter.vehicleId ? eq(vehicleDriverAssignments.vehicleId, filter.vehicleId) : undefined,
            filter.driverId ? eq(vehicleDriverAssignments.driverId, filter.driverId) : undefined,
          ),
        )
        .orderBy(desc(vehicleDriverAssignments.startsAt))
        .limit(100);
      return rows.map((r) => ({
        id: r.a.id,
        vehicle: { id: r.a.vehicleId, registrationNumber: r.registrationNumber },
        driver: { id: r.a.driverId, name: r.driverName },
        startsAt: r.a.startsAt.toISOString(),
        endsAt: r.a.endsAt?.toISOString() ?? null,
        reason: r.a.reason,
        assignedBy: r.assignedByName ?? null,
      }));
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  private validRegistration(raw: string, countryCode: string): string {
    const normalized = normalizeRegistration(raw);
    const error = registrationError(normalized, countryCode);
    if (error) throw Errors.validation([{ path: "registrationNumber", message: error }]);
    return normalized;
  }

  private async assertVendorUsable(tx: Transaction, vendorId: string): Promise<void> {
    const vendor = (await tx.select({ status: vendors.status }).from(vendors).where(and(eq(vendors.id, vendorId), isNull(vendors.deletedAt))))[0];
    if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
    if (vendor.status !== "active") throw Errors.validation([{ path: "vendorId", message: "The vendor is inactive" }]);
  }

  private async lockVehicle(tx: Transaction, id: string): Promise<VehicleRow> {
    return found((await tx.select().from(vehicles).where(and(eq(vehicles.id, id), isNull(vehicles.deletedAt))).for("update"))[0], "Vehicle");
  }

  private async currentAssignment(tx: Transaction, vehicleId: string) {
    return (
      await tx
        .select()
        .from(vehicleDriverAssignments)
        .where(and(eq(vehicleDriverAssignments.vehicleId, vehicleId), isNull(vehicleDriverAssignments.endsAt)))
        .for("update")
    )[0];
  }

  private async currentDriverAssignment(tx: Transaction, driverId: string) {
    return (
      await tx
        .select()
        .from(vehicleDriverAssignments)
        .where(and(eq(vehicleDriverAssignments.driverId, driverId), isNull(vehicleDriverAssignments.endsAt)))
        .for("update")
    )[0];
  }

  /** End the open driver assignment of a vehicle, if any. Returns whether one was ended. */
  async endCurrentAssignment(tx: Transaction, actor: AuthContext, vehicleId: string, at: Date, reason: string | null): Promise<boolean> {
    const open = await this.currentAssignment(tx, vehicleId);
    if (!open) return false;
    const endsAt = at > open.startsAt ? at : new Date(open.startsAt.getTime() + 1000);
    await tx
      .update(vehicleDriverAssignments)
      .set({ endsAt, endedBy: actor.userId, reason: reason ?? open.reason, version: bumpVersion(vehicleDriverAssignments.version) })
      .where(eq(vehicleDriverAssignments.id, open.id));
    await this.setOperational(tx, vehicleId, "available", "assigned");
    const payload = { vehicleId, driverId: open.driverId, endedAt: endsAt.toISOString(), reason };
    await this.audit.record(tx, { action: "vehicle.driver_unassigned", entityType: "vehicle", entityId: vehicleId, after: payload });
    await this.events.emit(tx, { type: "vehicle.driver_unassigned", aggregateType: "vehicle", aggregateId: vehicleId, vendorId: open.vendorId, payload });
    return true;
  }

  /** Change operational status only when it currently equals `from` (never overrides trips/maintenance). */
  private async setOperational(tx: Transaction, vehicleId: string, to: VehicleOperational, from: VehicleOperational): Promise<void> {
    await tx.update(vehicles).set({ operationalStatus: to }).where(and(eq(vehicles.id, vehicleId), eq(vehicles.operationalStatus, from)));
  }

  /** Re-home installed devices under the new vendor: close the old assignment, open a new one. */
  private async moveDevices(tx: Transaction, actor: AuthContext, vehicleId: string, newVendorId: string): Promise<void> {
    const now = new Date();
    const open = await tx
      .select()
      .from(deviceAssignments)
      .where(and(eq(deviceAssignments.vehicleId, vehicleId), isNull(deviceAssignments.endsAt)));
    for (const a of open) {
      await tx.update(deviceAssignments).set({ endsAt: now, endedBy: actor.userId, reason: "Vehicle moved to another vendor" }).where(eq(deviceAssignments.id, a.id));
      await tx.update(devices).set({ vendorId: newVendorId, version: bumpVersion(devices.version) }).where(eq(devices.id, a.deviceId));
      await tx.insert(deviceAssignments).values({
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

  private async removeAllDevices(tx: Transaction, actor: AuthContext, vehicleId: string, at: Date, reason: string): Promise<void> {
    const open = await tx.select().from(deviceAssignments).where(and(eq(deviceAssignments.vehicleId, vehicleId), isNull(deviceAssignments.endsAt)));
    for (const a of open) {
      await tx.update(deviceAssignments).set({ endsAt: at, endedBy: actor.userId, reason }).where(eq(deviceAssignments.id, a.id));
      await tx.update(devices).set({ status: "in_stock", vendorId: null, version: bumpVersion(devices.version) }).where(eq(devices.id, a.deviceId));
    }
  }

  private async load(tx: Transaction, id: string): Promise<VehicleDetail> {
    return found((await this.loadMany(tx, [id]))[0], "Vehicle");
  }

  /** Full details of the given vehicles that the caller can see (missing ids are omitted). */
  async loadMany(tx: Transaction, ids: string[]): Promise<VehicleDetail[]> {
    if (!ids.length) return [];
    const rows = await tx
      .select({ v: vehicles, vendorName: vendors.name, branchName: branches.name })
      .from(vehicles)
      .innerJoin(vendors, eq(vendors.id, vehicles.vendorId))
      .leftJoin(branches, eq(branches.id, vehicles.branchId))
      .where(and(inArray(vehicles.id, ids), isNull(vehicles.deletedAt)));
    if (!rows.length) return [];
    const bases = await this.enrich(tx, rows);
    const deviceRows = await tx
      .select({ a: deviceAssignments, d: devices })
      .from(deviceAssignments)
      .innerJoin(devices, eq(devices.id, deviceAssignments.deviceId))
      .where(and(inArray(deviceAssignments.vehicleId, rows.map((r) => r.v.id)), isNull(deviceAssignments.endsAt)));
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

  /** Add current driver, device flags and document alerts to a page of vehicles (3 queries, not N). */
  private async enrich(tx: Transaction, rows: { v: VehicleRow; vendorName: string; branchName: string | null }[]): Promise<VehicleListItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.v.id);
    const settings = await tenantSettings(tx);
    const soon = addDays(settings.today, EXPIRING_SOON_DAYS);

    const assignments = await tx
      .select({ vehicleId: vehicleDriverAssignments.vehicleId, driverId: drivers.id, driverName: drivers.name })
      .from(vehicleDriverAssignments)
      .innerJoin(drivers, eq(drivers.id, vehicleDriverAssignments.driverId))
      .where(and(inArray(vehicleDriverAssignments.vehicleId, ids), isNull(vehicleDriverAssignments.endsAt)));
    const deviceKinds = await tx
      .select({ vehicleId: deviceAssignments.vehicleId, kind: deviceAssignments.deviceKind })
      .from(deviceAssignments)
      .where(and(inArray(deviceAssignments.vehicleId, ids), isNull(deviceAssignments.endsAt)));
    const docAlerts = await tx
      .select({
        ownerId: documents.ownerId,
        expired: sql<number>`count(*) filter (where ${documents.expiresOn} < ${settings.today})::int`,
        soon: sql<number>`count(*) filter (where ${documents.expiresOn} >= ${settings.today} and ${documents.expiresOn} <= ${soon})::int`,
      })
      .from(documents)
      .where(
        and(
          eq(documents.ownerType, "vehicle"),
          inArray(documents.ownerId, ids),
          eq(documents.isCurrent, 1),
          isNull(documents.deletedAt),
          lte(documents.expiresOn, soon),
        ),
      )
      .groupBy(documents.ownerId);
    const states = await tx
      .select({ vehicleId: vehicleStates.vehicleId, connectivity: vehicleStates.connectivity, motion: vehicleStates.motion })
      .from(vehicleStates)
      .where(inArray(vehicleStates.vehicleId, ids));

    return rows.map(({ v, vendorName, branchName }) => {
      const a = assignments.find((x) => x.vehicleId === v.id);
      const alerts = docAlerts.find((x) => x.ownerId === v.id);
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
          telemetry: telemetryOf(states.find((x) => x.vehicleId === v.id)),
        }),
        odometerKm: v.odometerKm,
        hasGps: deviceKinds.some((d) => d.vehicleId === v.id && d.kind === "gps"),
        hasFuelSensor: deviceKinds.some((d) => d.vehicleId === v.id && d.kind === "fuel_sensor"),
        documentAlerts: { expired: alerts?.expired ?? 0, expiringSoon: alerts?.soon ?? 0 },
      };
    });
  }
}


/** The branch must exist in the tenant and be active. */
export async function assertBranchUsable(tx: Transaction, branchId: string): Promise<void> {
  const branch = (await tx.select({ status: branches.status }).from(branches).where(and(eq(branches.id, branchId), isNull(branches.deletedAt))))[0];
  if (!branch) throw Errors.validation([{ path: "branchId", message: "Choose an existing branch" }]);
  if (branch.status !== "active") throw Errors.validation([{ path: "branchId", message: "The branch is inactive" }]);
}
