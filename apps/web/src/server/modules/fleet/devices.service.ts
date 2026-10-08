import "server-only";
import type { DeviceInput, DeviceItem, DeviceUpdate, Page } from "@vms/contracts";
import { isValidImei, uuidv7 } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { col, isUniqueViolation, sys, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeRegex } from "../../core/query";
import type { DeviceAssignmentRow, DeviceRow, VehicleRow } from "./collections";
import { numeric } from "./numeric";

// Port of apps/api/src/modules/fleet/devices.service.ts.

/** devices.tank_capacity_litres is numeric(8, 1). */
const TANK_SCALE = 1;

/** GPS trackers and fuel sensors: register, install in a vehicle, remove. History is kept per installation. */
export class DevicesService {
  async list(query: { kind?: string; status?: string; search?: string; cursor?: string; limit: number }): Promise<Page<DeviceItem>> {
    const filters: Filter<DeviceRow>[] = [{ deletedAt: null }];
    if (query.kind) filters.push({ kind: query.kind });
    if (query.status) filters.push({ status: query.status });
    if (query.search) {
      const term = likeRegex(query.search);
      filters.push({ $or: [{ identifier: term }, { model: term }, { simNumber: term }] });
    }
    if (query.cursor) filters.push({ identifier: { $gt: query.cursor } });
    const rows = await col<DeviceRow>("devices")
      .find({ $and: filters }, { sort: { identifier: 1 }, limit: query.limit + 1 })
      .toArray();
    const page = rows.slice(0, query.limit);
    return { items: await this.enrich(page), nextCursor: rows.length > query.limit ? page[page.length - 1]!.identifier : null };
  }

  async get(id: string): Promise<DeviceItem> {
    return (await this.enrich([await this.find(id)]))[0]!;
  }

  /** The given devices that the caller can see (missing ids are omitted). */
  async loadMany(ids: string[]): Promise<DeviceItem[]> {
    if (!ids.length) return [];
    return this.enrich(await col<DeviceRow>("devices").find({ _id: { $in: ids }, deletedAt: null }).toArray());
  }

  async create(actor: AuthContext, input: DeviceInput): Promise<DeviceItem> {
    if (input.kind === "gps" && /^\d{15}$/.test(input.identifier) && !isValidImei(input.identifier)) {
      throw Errors.validation([{ path: "identifier", message: "This IMEI fails its check digit — check for a typo" }]);
    }
    const id = uuidv7();
    const duplicate = `Device ${input.identifier} from ${input.provider} is already registered.`;
    await tx(async () => {
      // devices_provider_identifier_uq is platform-wide. A duplicate-key error would abort the
      // MongoDB transaction, so check first; the catch stays as a race guard.
      if (await this.identifierTaken(input.provider, input.identifier, null)) throw Errors.conflict(duplicate);
      try {
        await col("devices").insertOne({
          id,
          tenantId: actor.tenantId!,
          kind: input.kind,
          provider: input.provider,
          identifier: input.identifier,
          model: input.model ?? null,
          simNumber: input.simNumber ?? null,
          simProvider: input.simProvider ?? null,
          sensorType: input.kind === "fuel_sensor" ? (input.sensorType ?? null) : null,
          tankCapacityLitres: input.kind === "fuel_sensor" ? numeric(input.tankCapacityLitres ?? null, TANK_SCALE) : null,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(duplicate);
        throw err;
      }
      await auditService.record({ action: "device.created", entityType: "device", entityId: id, after: input });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: DeviceUpdate): Promise<DeviceItem> {
    const { version, ...fields } = input;
    await tx(async () => {
      const current = await this.find(id);
      assertVersion(current, version);
      if (fields.status && current.status === "installed") throw Errors.conflict("Remove the device from its vehicle before changing its status.");
      const patch = definedOnly(fields) as Partial<DeviceRow>;
      if (patch.tankCapacityLitres !== undefined) patch.tankCapacityLitres = numeric(patch.tankCapacityLitres, TANK_SCALE);
      const duplicate = "Another device already uses this provider and identifier.";
      if (
        (patch.provider !== undefined || patch.identifier !== undefined) &&
        (await this.identifierTaken(patch.provider ?? current.provider, patch.identifier ?? current.identifier, id))
      ) {
        throw Errors.conflict(duplicate);
      }
      try {
        await col("devices").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(duplicate);
        throw err;
      }
      await auditService.record({ action: "device.updated", entityType: "device", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
    });
    return this.get(id);
  }

  async install(actor: AuthContext, id: string, vehicleId: string, reason: string | null): Promise<DeviceItem> {
    await tx(async () => {
      const device = await this.find(id);
      if (device.status !== "in_stock") throw Errors.conflict(`The device is ${device.status.replace("_", " ")}; only devices in stock can be installed.`);
      const vehicle = found(await col<VehicleRow>("vehicles").findOne({ _id: vehicleId, deletedAt: null }), "Vehicle");
      if (vehicle.lifecycleStatus === "archived") throw Errors.conflict("Archived vehicles cannot receive devices.");
      const now = new Date();
      const overlap = `This vehicle already has a ${device.kind === "gps" ? "GPS device" : "fuel sensor"}. Remove it first.`;
      // da_device_no_overlap / da_vehicle_kind_no_overlap (exclusion constraints over the whole tenant):
      // checked here because a duplicate-key error would abort the transaction.
      if (await this.overlapping(actor.tenantId!, id, vehicleId, device.kind, now)) throw Errors.conflict(overlap);
      try {
        await col("device_assignments").insertOne({
          id: uuidv7(),
          tenantId: actor.tenantId!,
          vendorId: vehicle.vendorId,
          deviceId: id,
          deviceKind: device.kind,
          vehicleId,
          startsAt: now,
          reason,
          assignedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(overlap);
        throw err;
      }
      await col("devices").updateOne({ _id: id }, { $set: { status: "installed", vendorId: vehicle.vendorId, updatedBy: actor.userId }, $inc: bumpVersion });
      const payload = { deviceId: id, kind: device.kind, provider: device.provider, identifier: device.identifier, vehicleId };
      await auditService.record({ action: "device.installed", entityType: "device", entityId: id, after: payload });
      await eventsService.emit({ type: "device.assigned", aggregateType: "vehicle", aggregateId: vehicleId, vendorId: vehicle.vendorId, payload });
    });
    return this.get(id);
  }

  async remove(actor: AuthContext, id: string, input: { reason?: string | null; markFaulty?: boolean }): Promise<DeviceItem> {
    await tx(async () => {
      const device = await this.find(id);
      const open = await col<DeviceAssignmentRow>("device_assignments").findOne({ deviceId: id, endsAt: null });
      if (!open) throw Errors.conflict("The device is not installed in a vehicle.");
      const now = new Date();
      await col("device_assignments").updateOne(
        { _id: open.id },
        { $set: { endsAt: now > open.startsAt ? now : new Date(open.startsAt.getTime() + 1000), endedBy: actor.userId, reason: input.reason ?? open.reason } },
      );
      const status = input.markFaulty ? "faulty" : "in_stock";
      await col("devices").updateOne({ _id: id }, { $set: { status, vendorId: null, updatedBy: actor.userId }, $inc: bumpVersion });
      const payload = { deviceId: id, kind: device.kind, vehicleId: open.vehicleId, status, reason: input.reason ?? null };
      await auditService.record({ action: "device.removed", entityType: "device", entityId: id, after: payload });
      await eventsService.emit({ type: "device.unassigned", aggregateType: "vehicle", aggregateId: open.vehicleId, vendorId: open.vendorId, payload });
    });
    return this.get(id);
  }

  // ── internals ──

  /** Inside tx() this read joins the transaction (the old SELECT … FOR UPDATE). */
  private async find(id: string): Promise<DeviceRow> {
    return found(await col<DeviceRow>("devices").findOne({ _id: id, deletedAt: null }), "Device");
  }

  private async identifierTaken(provider: string, identifier: string, selfId: string | null): Promise<boolean> {
    const clash = await sys<DeviceRow>("devices").findOne(
      { provider, identifier, deletedAt: null, ...(selfId ? { _id: { $ne: selfId } } : {}) },
      { projection: { _id: 1 } },
    );
    return !!clash;
  }

  /** An installation [startsAt, ∞) overlaps any row of the device, or of the vehicle for this kind, that is open or ends after startsAt. */
  private async overlapping(tenantId: string, deviceId: string, vehicleId: string, kind: string, startsAt: Date): Promise<boolean> {
    const clash = await sys<DeviceAssignmentRow>("device_assignments").findOne(
      {
        tenantId,
        $and: [{ $or: [{ deviceId }, { vehicleId, deviceKind: kind }] }, { $or: [{ endsAt: null }, { endsAt: { $gt: startsAt } }] }],
      } as Filter<DeviceAssignmentRow>,
      { projection: { _id: 1 } },
    );
    return !!clash;
  }

  private async enrich(rows: DeviceRow[]): Promise<DeviceItem[]> {
    if (!rows.length) return [];
    // device_assignments INNER JOIN vehicles, both under the caller's scope.
    const assignments = await col<DeviceAssignmentRow>("device_assignments")
      .find({ deviceId: { $in: rows.map((r) => r.id) }, endsAt: null }, { projection: { deviceId: 1, vehicleId: 1, startsAt: 1 } })
      .toArray();
    const vehicleRows = assignments.length
      ? await col<VehicleRow>("vehicles").find({ _id: { $in: assignments.map((a) => a.vehicleId) } }, { projection: { registrationNumber: 1 } }).toArray()
      : [];
    const open = assignments.flatMap((a) => {
      const v = vehicleRows.find((x) => x._id === a.vehicleId);
      return v ? [{ deviceId: a.deviceId, vehicleId: v._id, registrationNumber: v.registrationNumber, since: a.startsAt }] : [];
    });
    return rows.map((d) => {
      const a = open.find((o) => o.deviceId === d.id);
      return {
        id: d.id,
        kind: d.kind as DeviceItem["kind"],
        provider: d.provider,
        identifier: d.identifier,
        model: d.model,
        simNumber: d.simNumber,
        simProvider: d.simProvider,
        sensorType: d.sensorType,
        tankCapacityLitres: d.tankCapacityLitres,
        status: d.status as DeviceItem["status"],
        vehicle: a ? { id: a.vehicleId, registrationNumber: a.registrationNumber, since: a.since.toISOString() } : null,
        notes: d.notes,
        version: d.version,
      };
    });
  }
}

export const devicesService = new DevicesService();
