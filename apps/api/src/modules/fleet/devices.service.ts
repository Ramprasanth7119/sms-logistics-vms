import { Injectable } from "@nestjs/common";
import type { DeviceInput, DeviceItem, DeviceUpdate, Page } from "@vms/contracts";
import { deviceAssignments, devices, type Transaction, vehicles } from "@vms/db";
import { isValidImei, uuidv7 } from "@vms/domain";
import { and, asc, eq, gt, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isExclusionViolation, isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, likeTerm } from "../../common/query";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

type DeviceRow = typeof devices.$inferSelect;

/** GPS trackers and fuel sensors: register, install in a vehicle, remove. History is kept per installation. */
@Injectable()
export class DevicesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(query: { kind?: string; status?: string; search?: string; cursor?: string; limit: number }): Promise<Page<DeviceItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(devices.deletedAt)];
      if (query.kind) filters.push(eq(devices.kind, query.kind));
      if (query.status) filters.push(eq(devices.status, query.status));
      if (query.search) filters.push(or(ilike(devices.identifier, likeTerm(query.search)), ilike(devices.model, likeTerm(query.search)), ilike(devices.simNumber, likeTerm(query.search)))!);
      if (query.cursor) filters.push(gt(devices.identifier, query.cursor));
      const rows = await tx.select().from(devices).where(and(...filters)).orderBy(asc(devices.identifier)).limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      return { items: await this.enrich(tx, page), nextCursor: rows.length > query.limit ? page[page.length - 1]!.identifier : null };
    });
  }

  get(id: string): Promise<DeviceItem> {
    return this.db.tx(async (tx) => (await this.enrich(tx, [await this.find(tx, id)]))[0]!);
  }

  /** The given devices that the caller can see (missing ids are omitted). */
  async loadMany(tx: Transaction, ids: string[]): Promise<DeviceItem[]> {
    if (!ids.length) return [];
    return this.enrich(tx, await tx.select().from(devices).where(and(inArray(devices.id, ids), isNull(devices.deletedAt))));
  }

  async create(actor: AuthContext, input: DeviceInput): Promise<DeviceItem> {
    if (input.kind === "gps" && /^\d{15}$/.test(input.identifier) && !isValidImei(input.identifier)) {
      throw Errors.validation([{ path: "identifier", message: "This IMEI fails its check digit — check for a typo" }]);
    }
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      try {
        await tx.insert(devices).values({
          id,
          tenantId: actor.tenantId!,
          kind: input.kind,
          provider: input.provider,
          identifier: input.identifier,
          model: input.model ?? null,
          simNumber: input.simNumber ?? null,
          simProvider: input.simProvider ?? null,
          sensorType: input.kind === "fuel_sensor" ? (input.sensorType ?? null) : null,
          tankCapacityLitres: input.kind === "fuel_sensor" ? (input.tankCapacityLitres ?? null) : null,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`Device ${input.identifier} from ${input.provider} is already registered.`);
        throw err;
      }
      await this.audit.record(tx, { action: "device.created", entityType: "device", entityId: id, after: input });
    });
    return this.get(id);
  }

  async update(actor: AuthContext, id: string, input: DeviceUpdate): Promise<DeviceItem> {
    const { version, ...fields } = input;
    await this.db.tx(async (tx) => {
      const current = await this.find(tx, id, true);
      assertVersion(current, version);
      if (fields.status && current.status === "installed") throw Errors.conflict("Remove the device from its vehicle before changing its status.");
      const patch = definedOnly(fields);
      try {
        await tx.update(devices).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(devices.version) }).where(eq(devices.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("Another device already uses this provider and identifier.");
        throw err;
      }
      await this.audit.record(tx, { action: "device.updated", entityType: "device", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
    });
    return this.get(id);
  }

  async install(actor: AuthContext, id: string, vehicleId: string, reason: string | null): Promise<DeviceItem> {
    await this.db.tx(async (tx) => {
      const device = await this.find(tx, id, true);
      if (device.status !== "in_stock") throw Errors.conflict(`The device is ${device.status.replace("_", " ")}; only devices in stock can be installed.`);
      const vehicle = found((await tx.select().from(vehicles).where(and(eq(vehicles.id, vehicleId), isNull(vehicles.deletedAt))))[0], "Vehicle");
      if (vehicle.lifecycleStatus === "archived") throw Errors.conflict("Archived vehicles cannot receive devices.");
      const now = new Date();
      try {
        await tx.insert(deviceAssignments).values({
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
        if (isExclusionViolation(err)) {
          throw Errors.conflict(`This vehicle already has a ${device.kind === "gps" ? "GPS device" : "fuel sensor"}. Remove it first.`);
        }
        throw err;
      }
      await tx
        .update(devices)
        .set({ status: "installed", vendorId: vehicle.vendorId, updatedBy: actor.userId, version: bumpVersion(devices.version) })
        .where(eq(devices.id, id));
      const payload = { deviceId: id, kind: device.kind, provider: device.provider, identifier: device.identifier, vehicleId };
      await this.audit.record(tx, { action: "device.installed", entityType: "device", entityId: id, after: payload });
      await this.events.emit(tx, { type: "device.assigned", aggregateType: "vehicle", aggregateId: vehicleId, vendorId: vehicle.vendorId, payload });
    });
    return this.get(id);
  }

  async remove(actor: AuthContext, id: string, input: { reason?: string | null; markFaulty?: boolean }): Promise<DeviceItem> {
    await this.db.tx(async (tx) => {
      const device = await this.find(tx, id, true);
      const open = (await tx.select().from(deviceAssignments).where(and(eq(deviceAssignments.deviceId, id), isNull(deviceAssignments.endsAt))))[0];
      if (!open) throw Errors.conflict("The device is not installed in a vehicle.");
      const now = new Date();
      await tx
        .update(deviceAssignments)
        .set({ endsAt: now > open.startsAt ? now : new Date(open.startsAt.getTime() + 1000), endedBy: actor.userId, reason: input.reason ?? open.reason })
        .where(eq(deviceAssignments.id, open.id));
      const status = input.markFaulty ? "faulty" : "in_stock";
      await tx.update(devices).set({ status, vendorId: null, updatedBy: actor.userId, version: bumpVersion(devices.version) }).where(eq(devices.id, id));
      const payload = { deviceId: id, kind: device.kind, vehicleId: open.vehicleId, status, reason: input.reason ?? null };
      await this.audit.record(tx, { action: "device.removed", entityType: "device", entityId: id, after: payload });
      await this.events.emit(tx, { type: "device.unassigned", aggregateType: "vehicle", aggregateId: open.vehicleId, vendorId: open.vendorId, payload });
    });
    return this.get(id);
  }

  private async find(tx: Transaction, id: string, lock = false): Promise<DeviceRow> {
    const q = tx.select().from(devices).where(and(eq(devices.id, id), isNull(devices.deletedAt)));
    return found((lock ? await q.for("update") : await q)[0], "Device");
  }

  private async enrich(tx: Transaction, rows: DeviceRow[]): Promise<DeviceItem[]> {
    if (!rows.length) return [];
    const open = await tx
      .select({ deviceId: deviceAssignments.deviceId, vehicleId: vehicles.id, registrationNumber: vehicles.registrationNumber, since: deviceAssignments.startsAt })
      .from(deviceAssignments)
      .innerJoin(vehicles, eq(vehicles.id, deviceAssignments.vehicleId))
      .where(and(inArray(deviceAssignments.deviceId, rows.map((r) => r.id)), isNull(deviceAssignments.endsAt)));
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
