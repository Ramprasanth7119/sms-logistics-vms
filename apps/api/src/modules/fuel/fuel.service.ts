import { Injectable } from "@nestjs/common";
import type { EfficiencyResponse, FuelEventItem, FuelTransactionInput, FuelTransactionItem, FuelTransactionUpdate, Page } from "@vms/contracts";
import {
  deviceAssignments,
  devices,
  drivers,
  files,
  fuelEvents,
  fuelTransactions,
  telemetryPoints,
  type Transaction,
  trips,
  vehicleDriverAssignments,
  vehicles,
  vendors,
} from "@vms/db";
import { efficiency, type FuelFlag, fuelTransactionFlags, isAbnormalMileage, uuidv7 } from "@vms/domain";
import { and, desc, eq, gte, inArray, isNull, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { assertVersion, bumpVersion, definedOnly, found, inOrder } from "../../common/query";
import { tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";
import { postAutomatic } from "../finance/postings";

/** An approved fill is a fuel expense of its vehicle (GST does not apply to diesel and petrol). */
async function postFuel(tx: Transaction, f: TxRow): Promise<void> {
  await postAutomatic(tx, {
    tenantId: f.tenantId,
    vendorId: f.vendorId,
    kind: "expense",
    categoryCode: "fuel",
    source: "fuel",
    sourceId: f.id,
    at: f.filledAt,
    amount: f.totalCost,
    total: f.totalCost,
    vehicleId: f.vehicleId,
    tripId: f.tripId,
    driverId: f.driverId,
    supplierId: f.supplierId,
    reference: f.billNumber,
    description: `Fuel ${f.litres} L${f.stationName ? ` at ${f.stationName}` : ""}`,
  });
}

type TxRow = typeof fuelTransactions.$inferSelect;
type EventRow = typeof fuelEvents.$inferSelect;
const NONE = "00000000-0000-0000-0000-000000000000";
const money = (n: number) => n.toFixed(2);

/** Tank capacity: from the installed fuel sensor, else the vehicle record. */
export async function tankCapacity(tx: Transaction, vehicleId: string): Promise<number | null> {
  const [sensor] = await tx
    .select({ litres: devices.tankCapacityLitres })
    .from(deviceAssignments)
    .innerJoin(devices, eq(devices.id, deviceAssignments.deviceId))
    .where(and(eq(deviceAssignments.vehicleId, vehicleId), eq(deviceAssignments.deviceKind, "fuel_sensor"), isNull(deviceAssignments.endsAt)));
  if (sensor?.litres) return Number(sensor.litres);
  const [v] = await tx.select({ litres: vehicles.tankCapacityLitres }).from(vehicles).where(eq(vehicles.id, vehicleId));
  return v?.litres ? Number(v.litres) : null;
}

/**
 * Link a fill and a sensor-detected refill of the same vehicle: within 3 hours and the litres
 * agreeing within 15 % (at least 15 L). Called from both sides, whichever arrives second.
 */
export async function matchRefill(tx: Transaction, vehicleId: string, at: Date, litres: number, side: { transactionId?: string; eventId?: string }): Promise<string | null> {
  const window = [new Date(at.getTime() - 3 * 3600_000), new Date(at.getTime() + 3 * 3600_000)] as const;
  const tolerance = Math.max(15, litres * 0.15);
  if (side.transactionId) {
    const candidates = await tx
      .select()
      .from(fuelEvents)
      .where(and(eq(fuelEvents.vehicleId, vehicleId), inArray(fuelEvents.type, ["refill", "refill_without_bill"]), eq(fuelEvents.status, "open"), gte(fuelEvents.detectedAt, window[0]), lte(fuelEvents.detectedAt, window[1])));
    const best = candidates.filter((e) => Math.abs(Number(e.deltaLitres) - litres) <= tolerance).sort((a, b) => Math.abs(a.detectedAt.getTime() - at.getTime()) - Math.abs(b.detectedAt.getTime() - at.getTime()))[0];
    if (!best) return null;
    await tx.update(fuelEvents).set({ type: "refill", status: "matched", transactionId: side.transactionId }).where(eq(fuelEvents.id, best.id));
    await tx.update(fuelTransactions).set({ fuelEventId: best.id }).where(eq(fuelTransactions.id, side.transactionId));
    return best.id;
  }
  const candidates = await tx
    .select()
    .from(fuelTransactions)
    .where(and(eq(fuelTransactions.vehicleId, vehicleId), isNull(fuelTransactions.fuelEventId), isNull(fuelTransactions.deletedAt), ne(fuelTransactions.status, "rejected"), gte(fuelTransactions.filledAt, window[0]), lte(fuelTransactions.filledAt, window[1])));
  const best = candidates.find((t) => Math.abs(Number(t.litres) - litres) <= tolerance);
  if (!best) return null;
  await tx.update(fuelTransactions).set({ fuelEventId: side.eventId!, flags: sql`${fuelTransactions.flags} - 'no_sensor_rise'` }).where(eq(fuelTransactions.id, best.id));
  await tx.update(fuelEvents).set({ status: "matched", transactionId: best.id }).where(eq(fuelEvents.id, side.eventId!));
  // A "bill without refill" raised for this fill is now explained.
  await tx
    .update(fuelEvents)
    .set({ status: "explained", resolution: "Sensor refill detected later" })
    .where(and(eq(fuelEvents.transactionId, best.id), eq(fuelEvents.type, "bill_without_refill"), eq(fuelEvents.status, "open")));
  return best.id;
}

@Injectable()
export class FuelService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  // ── transactions ──

  list(actor: AuthContext, q: { vehicleId?: string; vendorId?: string; driverId?: string; status?: string; source?: string; from?: string; to?: string; flagged?: string; cursor?: string; limit: number }): Promise<Page<FuelTransactionItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(fuelTransactions.deletedAt)];
      if (q.vehicleId) filters.push(eq(fuelTransactions.vehicleId, q.vehicleId));
      if (q.vendorId) filters.push(eq(fuelTransactions.vendorId, q.vendorId));
      if (q.driverId) filters.push(eq(fuelTransactions.driverId, q.driverId));
      if (q.status) filters.push(eq(fuelTransactions.status, q.status));
      if (q.source) filters.push(eq(fuelTransactions.source, q.source));
      if (q.from) filters.push(gte(fuelTransactions.filledAt, new Date(q.from)));
      if (q.to) filters.push(lt(fuelTransactions.filledAt, new Date(q.to)));
      if (q.flagged === "true") filters.push(sql`jsonb_array_length(${fuelTransactions.flags}) > 0`);
      if (actor.scope === "self") filters.push(await this.selfFilter(tx, actor));
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        filters.push(sql`(${fuelTransactions.filledAt}, ${fuelTransactions.id}) < (${at}::timestamptz, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(fuelTransactions)
        .where(and(...filters))
        .orderBy(desc(fuelTransactions.filledAt), desc(fuelTransactions.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.enrich(tx, page), nextCursor: rows.length > q.limit && last ? `${last.filledAt.toISOString()}|${last.id}` : null };
    });
  }

  get(actor: AuthContext, id: string): Promise<FuelTransactionItem> {
    return this.db.tx(async (tx) => found((await this.loadMany(tx, actor, [id]))[0], "Fuel record"));
  }

  async loadMany(tx: Transaction, actor: AuthContext, ids: string[], options: { withinDays?: number } = {}): Promise<FuelTransactionItem[]> {
    if (!ids.length) return [];
    const filters: SQL[] = [inArray(fuelTransactions.id, ids), isNull(fuelTransactions.deletedAt)];
    if (options.withinDays) filters.push(sql`${fuelTransactions.filledAt} > now() - make_interval(days => ${options.withinDays})`);
    if (actor.scope === "self") filters.push(await this.selfFilter(tx, actor));
    return this.enrich(tx, await tx.select().from(fuelTransactions).where(and(...filters)));
  }

  async create(actor: AuthContext, input: FuelTransactionInput): Promise<FuelTransactionItem> {
    const id = input.id ?? uuidv7();
    await this.db.tx(async (tx) => {
      const vehicle = found((await tx.select().from(vehicles).where(and(eq(vehicles.id, input.vehicleId), isNull(vehicles.deletedAt))))[0], "Vehicle");
      const filledAt = new Date(input.filledAt);
      if (filledAt.getTime() > Date.now() + 5 * 60_000) throw Errors.validation([{ path: "filledAt", message: "The fill cannot be in the future" }]);
      const currentDriver = (
        await tx
          .select({ driverId: vehicleDriverAssignments.driverId })
          .from(vehicleDriverAssignments)
          .where(and(eq(vehicleDriverAssignments.vehicleId, vehicle.id), isNull(vehicleDriverAssignments.endsAt)))
      )[0]?.driverId;
      let driverId = currentDriver ?? null;
      if (actor.scope === "self") {
        const me = (await tx.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, actor.userId)))[0];
        if (!me) throw Errors.forbidden("Your account is not linked to a driver.");
        const onTrip = (await tx.select({ id: trips.id }).from(trips).where(and(eq(trips.vehicleId, vehicle.id), eq(trips.driverId, me.id))))[0];
        if (currentDriver !== me.id && !onTrip) throw Errors.forbidden("You can record fuel only for the vehicle you drive.");
        driverId = me.id;
      }
      const litres = Number(input.litres);
      const price = input.pricePerLitre ? Number(input.pricePerLitre) : null;
      const total = input.totalCost ? Number(input.totalCost) : price !== null ? litres * price : null;
      if (total === null) throw Errors.validation([{ path: "totalCost", message: "Enter the price per litre or the total" }]);
      const capacity = await tankCapacity(tx, vehicle.id);
      if (capacity && litres > capacity * 1.5) throw Errors.validation([{ path: "litres", message: `More than the ${capacity} L tank can hold` }]);
      if (input.receiptFileId) await this.assertReceipt(tx, input.receiptFileId, vehicle.id);
      const tripId =
        input.tripId ??
        (
          await tx
            .select({ id: trips.id })
            .from(trips)
            .where(and(eq(trips.vehicleId, vehicle.id), isNull(trips.deletedAt), lte(trips.startedAt, filledAt), or(isNull(trips.completedAt), gte(trips.completedAt, filledAt))))
            .orderBy(desc(trips.startedAt))
            .limit(1)
        )[0]?.id ??
        null;
      const flags = await this.flagsFor(tx, vehicle.id, filledAt, litres, price, input.odometerKm ? Number(input.odometerKm) : null, capacity);
      // Clean fills recorded by an approver need no second look.
      const status = actor.permissions.has("fuel.approve") && actor.scope !== "self" && !flags.length ? "approved" : "pending";
      await tx.insert(fuelTransactions).values({
        id,
        tenantId: actor.tenantId!,
        vendorId: vehicle.vendorId,
        vehicleId: vehicle.id,
        driverId,
        tripId,
        filledAt,
        litres: litres.toFixed(2),
        pricePerLitre: price === null ? null : price.toFixed(2),
        totalCost: money(total),
        fuelType: input.fuelType ?? vehicle.fuelType ?? "diesel",
        stationName: input.stationName ?? null,
        supplierId: input.supplierId ?? null,
        odometerKm: input.odometerKm ?? null,
        fullTank: input.fullTank ?? true,
        paymentMode: input.paymentMode ?? "fleet_card",
        billNumber: input.billNumber ?? null,
        source: input.source ?? (input.receiptFileId ? "bill" : "manual"),
        receiptFileId: input.receiptFileId ?? null,
        status,
        approvedBy: status === "approved" ? actor.userId : null,
        approvedAt: status === "approved" ? new Date() : null,
        flags,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      if (status === "approved") await postFuel(tx, (await tx.select().from(fuelTransactions).where(eq(fuelTransactions.id, id)))[0]!);
      const matched = await matchRefill(tx, vehicle.id, filledAt, litres, { transactionId: id });
      if (!matched && (await this.sensorReportedAround(tx, vehicle.id, filledAt))) {
        await tx.update(fuelTransactions).set({ flags: sql`${fuelTransactions.flags} || '["no_sensor_rise"]'::jsonb` }).where(eq(fuelTransactions.id, id));
        await tx.insert(fuelEvents).values({
          id: uuidv7(),
          tenantId: actor.tenantId!,
          vendorId: vehicle.vendorId,
          vehicleId: vehicle.id,
          tripId,
          type: "bill_without_refill",
          detectedAt: filledAt,
          deltaLitres: litres.toFixed(1),
          transactionId: id,
          details: { billNumber: input.billNumber ?? null, stationName: input.stationName ?? null },
        });
        await this.events.emit(tx, { type: "fuel.anomaly", aggregateType: "vehicle", aggregateId: vehicle.id, vendorId: vehicle.vendorId, payload: { kind: "bill_without_refill", transactionId: id, litres } });
      }
      await this.audit.record(tx, { action: "fuel.recorded", entityType: "fuel_transaction", entityId: id, after: { vehicleId: vehicle.id, litres, total, flags } });
      await this.events.emit(tx, { type: "fuel.recorded", aggregateType: "vehicle", aggregateId: vehicle.id, vendorId: vehicle.vendorId, payload: { transactionId: id, litres, totalCost: money(total), status } });
    });
    return this.get(actor, id);
  }

  async update(actor: AuthContext, id: string, input: FuelTransactionUpdate): Promise<FuelTransactionItem> {
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, actor, id);
      assertVersion(current, input.version);
      if (current.status !== "pending") throw Errors.conflict("Only pending fuel records can be edited.");
      const { version: _version, filledAt, ...rest } = input;
      const patch: Partial<TxRow> = { ...(definedOnly(rest) as Partial<TxRow>), ...(filledAt ? { filledAt: new Date(filledAt) } : {}) };
      const litres = Number(patch.litres ?? current.litres);
      const price = patch.pricePerLitre !== undefined ? (patch.pricePerLitre === null ? null : Number(patch.pricePerLitre)) : current.pricePerLitre ? Number(current.pricePerLitre) : null;
      if (input.totalCost === undefined && price !== null && (input.litres || input.pricePerLitre)) patch.totalCost = money(litres * price);
      if (input.receiptFileId) await this.assertReceipt(tx, input.receiptFileId, current.vehicleId);
      const capacity = await tankCapacity(tx, current.vehicleId);
      const keep = (current.flags as string[]).filter((f) => f === "no_sensor_rise");
      patch.flags = [...(await this.flagsFor(tx, current.vehicleId, patch.filledAt ?? current.filledAt, litres, price, Number(patch.odometerKm ?? current.odometerKm ?? NaN) || null, capacity, id)), ...keep];
      await tx
        .update(fuelTransactions)
        .set({ ...patch, updatedBy: actor.userId, version: bumpVersion(fuelTransactions.version) })
        .where(eq(fuelTransactions.id, id));
      await this.audit.record(tx, { action: "fuel.updated", entityType: "fuel_transaction", entityId: id, after: { fields: Object.keys(definedOnly(rest)) } });
    });
    return this.get(actor, id);
  }

  async decide(actor: AuthContext, id: string, decision: "approve" | "reject", input: { reason?: string; version: number }): Promise<FuelTransactionItem> {
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, actor, id);
      assertVersion(current, input.version);
      if (current.status !== "pending") throw Errors.conflict(`This fuel record was already ${current.status}.`);
      await tx
        .update(fuelTransactions)
        .set({
          status: decision === "approve" ? "approved" : "rejected",
          approvedBy: actor.userId,
          approvedAt: new Date(),
          rejectReason: decision === "reject" ? input.reason! : null,
          updatedBy: actor.userId,
          version: bumpVersion(fuelTransactions.version),
        })
        .where(eq(fuelTransactions.id, id));
      if (decision === "approve") await postFuel(tx, { ...current, status: "approved" });
      await this.audit.record(tx, { action: decision === "approve" ? "fuel.approved" : "fuel.rejected", entityType: "fuel_transaction", entityId: id, after: { reason: input.reason ?? null } });
      await this.events.emit(tx, {
        type: decision === "approve" ? "fuel.approved" : "fuel.rejected",
        aggregateType: "vehicle",
        aggregateId: current.vehicleId,
        vendorId: current.vendorId,
        payload: { transactionId: id },
      });
    });
    return this.get(actor, id);
  }

  // ── anomalies ──

  listEvents(q: { vehicleId?: string; status?: string; type?: string; open?: string; cursor?: string; limit: number }): Promise<Page<FuelEventItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (q.vehicleId) filters.push(eq(fuelEvents.vehicleId, q.vehicleId));
      if (q.status) filters.push(eq(fuelEvents.status, q.status));
      if (q.type) filters.push(eq(fuelEvents.type, q.type));
      // "Open" anomalies: everything unresolved except refills still waiting for their bill (a few hours).
      if (q.open === "true") filters.push(eq(fuelEvents.status, "open"), ne(fuelEvents.type, "refill"));
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        filters.push(sql`(${fuelEvents.detectedAt}, ${fuelEvents.id}) < (${at}::timestamptz, ${id}::uuid)`);
      }
      const rows = await tx
        .select({ e: fuelEvents, reg: vehicles.registrationNumber, vendorName: vendors.name })
        .from(fuelEvents)
        .innerJoin(vehicles, eq(vehicles.id, fuelEvents.vehicleId))
        .innerJoin(vendors, eq(vendors.id, fuelEvents.vendorId))
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(fuelEvents.detectedAt), desc(fuelEvents.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: page.map(({ e, reg, vendorName }) => eventItem(e, reg, vendorName)), nextCursor: rows.length > q.limit && last ? `${last.e.detectedAt.toISOString()}|${last.e.id}` : null };
    });
  }

  async resolveEvent(actor: AuthContext, id: string, input: { outcome: "explained" | "confirmed"; resolution: string }): Promise<FuelEventItem> {
    return this.db.tx(async (tx) => {
      const e = found((await tx.select().from(fuelEvents).where(eq(fuelEvents.id, id)).for("update"))[0], "Fuel event");
      if (e.status !== "open") throw Errors.conflict("This event is already resolved.");
      await tx.update(fuelEvents).set({ status: input.outcome, resolution: input.resolution, resolvedBy: actor.userId, resolvedAt: new Date() }).where(eq(fuelEvents.id, id));
      await this.audit.record(tx, { action: "fuel.event_resolved", entityType: "fuel_event", entityId: id, after: input });
      const [row] = await tx
        .select({ e: fuelEvents, reg: vehicles.registrationNumber, vendorName: vendors.name })
        .from(fuelEvents)
        .innerJoin(vehicles, eq(vehicles.id, fuelEvents.vehicleId))
        .innerJoin(vendors, eq(vendors.id, fuelEvents.vendorId))
        .where(eq(fuelEvents.id, id));
      return eventItem(row!.e, row!.reg, row!.vendorName);
    });
  }

  // ── efficiency ──

  /**
   * Mileage over a period: distance of trips completed in it (validated GPS or odometer) over the
   * fuel filled in it (approved or awaiting approval: approval is about payment, the fuel was used); cost per km likewise. Per vehicle, per driver, daily trend, and
   * the previous period of the same length for comparison.
   */
  efficiency(q: { from: string; to: string; vendorId?: string; vehicleId?: string }): Promise<EfficiencyResponse> {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (to <= from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    if (to.getTime() - from.getTime() > 400 * 86_400_000) throw Errors.validation([{ path: "to", message: "Choose at most 400 days" }]);
    const days = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86_400_000));
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const scope = (vendorCol: typeof trips.vendorId | typeof fuelTransactions.vendorId, vehicleCol: typeof trips.vehicleId | typeof fuelTransactions.vehicleId): SQL[] => [
        ...(q.vendorId ? [eq(vendorCol, q.vendorId)] : []),
        ...(q.vehicleId ? [eq(vehicleCol, q.vehicleId)] : []),
      ];
      const period = async (a: Date, b: Date) => {
        const [tripsByVehicle, fuelByVehicle, tripsByDriver, fuelByDriver] = await inOrder([
          tx
            .select({ id: trips.vehicleId, km: sql<string>`sum(${trips.actualDistanceKm})`, n: sql<number>`count(*)::int` })
            .from(trips)
            .where(and(eq(trips.status, "completed"), gte(trips.completedAt, a), lt(trips.completedAt, b), isNull(trips.deletedAt), ...scope(trips.vendorId, trips.vehicleId)))
            .groupBy(trips.vehicleId),
          tx
            .select({ id: fuelTransactions.vehicleId, litres: sql<string>`sum(${fuelTransactions.litres})`, cost: sql<string>`sum(${fuelTransactions.totalCost})` })
            .from(fuelTransactions)
            .where(and(ne(fuelTransactions.status, "rejected"), gte(fuelTransactions.filledAt, a), lt(fuelTransactions.filledAt, b), isNull(fuelTransactions.deletedAt), ...scope(fuelTransactions.vendorId, fuelTransactions.vehicleId)))
            .groupBy(fuelTransactions.vehicleId),
          tx
            .select({ id: trips.driverId, km: sql<string>`sum(${trips.actualDistanceKm})`, n: sql<number>`count(*)::int` })
            .from(trips)
            .where(and(eq(trips.status, "completed"), gte(trips.completedAt, a), lt(trips.completedAt, b), isNull(trips.deletedAt), ...scope(trips.vendorId, trips.vehicleId)))
            .groupBy(trips.driverId),
          tx
            .select({ id: fuelTransactions.driverId, litres: sql<string>`sum(${fuelTransactions.litres})`, cost: sql<string>`sum(${fuelTransactions.totalCost})` })
            .from(fuelTransactions)
            .where(and(ne(fuelTransactions.status, "rejected"), gte(fuelTransactions.filledAt, a), lt(fuelTransactions.filledAt, b), isNull(fuelTransactions.deletedAt), ...scope(fuelTransactions.vendorId, fuelTransactions.vehicleId)))
            .groupBy(fuelTransactions.driverId),
        ]);
        return { tripsByVehicle, fuelByVehicle, tripsByDriver, fuelByDriver };
      };
      const now = await period(from, to);
      const before = await period(new Date(from.getTime() - (to.getTime() - from.getTime())), from);
      const sum = (rows: { km?: string; litres?: string; cost?: string }[], k: "km" | "litres" | "cost") => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
      const totalsOf = (p: typeof now) => efficiency(sum(p.tripsByVehicle, "km"), sum(p.fuelByVehicle, "litres"), sum(p.fuelByVehicle, "cost"), days);

      const vehicleIds = [...new Set([...now.tripsByVehicle, ...now.fuelByVehicle].map((r) => r.id).filter((x): x is string => !!x))];
      const driverIds = [...new Set([...now.tripsByDriver, ...now.fuelByDriver].map((r) => r.id).filter((x): x is string => !!x))];
      const [vehicleRows, driverRows, anomalyRows, openCount, pendingCount, trendFuel, trendTrips] = await inOrder([
        tx
          .select({ id: vehicles.id, reg: vehicles.registrationNumber, type: vehicles.vehicleType, vendorId: vehicles.vendorId, vendorName: vendors.name })
          .from(vehicles)
          .innerJoin(vendors, eq(vendors.id, vehicles.vendorId))
          .where(inArray(vehicles.id, vehicleIds.length ? vehicleIds : [NONE])),
        tx
          .select({ id: drivers.id, name: drivers.name, vendorId: drivers.vendorId, vendorName: vendors.name })
          .from(drivers)
          .innerJoin(vendors, eq(vendors.id, drivers.vendorId))
          .where(inArray(drivers.id, driverIds.length ? driverIds : [NONE])),
        tx
          .select({ id: fuelEvents.vehicleId, n: sql<number>`count(*)::int` })
          .from(fuelEvents)
          .where(and(gte(fuelEvents.detectedAt, from), lt(fuelEvents.detectedAt, to), ne(fuelEvents.type, "refill"), ne(fuelEvents.status, "explained")))
          .groupBy(fuelEvents.vehicleId),
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(fuelEvents)
          .where(and(eq(fuelEvents.status, "open"), ne(fuelEvents.type, "refill"), ...(q.vendorId ? [eq(fuelEvents.vendorId, q.vendorId)] : []), ...(q.vehicleId ? [eq(fuelEvents.vehicleId, q.vehicleId)] : []))),
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(fuelTransactions)
          .where(and(eq(fuelTransactions.status, "pending"), isNull(fuelTransactions.deletedAt), ...scope(fuelTransactions.vendorId, fuelTransactions.vehicleId))),
        tx.execute<{ day: string; litres: string; cost: string }>(sql`
          select to_char((filled_at at time zone ${settings.timezone})::date, 'YYYY-MM-DD') as day, sum(litres) as litres, sum(total_cost) as cost
          from ${fuelTransactions}
          where status <> 'rejected' and deleted_at is null and filled_at >= ${from} and filled_at < ${to}
            ${q.vendorId ? sql`and vendor_id = ${q.vendorId}` : sql``} ${q.vehicleId ? sql`and vehicle_id = ${q.vehicleId}` : sql``}
          group by 1`),
        tx.execute<{ day: string; km: string }>(sql`
          select to_char((completed_at at time zone ${settings.timezone})::date, 'YYYY-MM-DD') as day, sum(actual_distance_km) as km
          from ${trips}
          where status = 'completed' and deleted_at is null and completed_at >= ${from} and completed_at < ${to}
            ${q.vendorId ? sql`and vendor_id = ${q.vendorId}` : sql``} ${q.vehicleId ? sql`and vehicle_id = ${q.vehicleId}` : sql``}
          group by 1`),
      ]);

      const trend: EfficiencyResponse["trend"] = [];
      for (let d = 0; d < days; d++) {
        const date = new Intl.DateTimeFormat("en-CA", { timeZone: settings.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(from.getTime() + d * 86_400_000 + 3600_000));
        if (trend.some((t) => t.date === date)) continue;
        const f = trendFuel.rows.find((r) => r.day === date);
        const t = trendTrips.rows.find((r) => r.day === date);
        trend.push({ date, litres: Math.round(Number(f?.litres ?? 0) * 10) / 10, cost: Math.round(Number(f?.cost ?? 0)), distanceKm: Math.round(Number(t?.km ?? 0)) });
      }

      return {
        from: from.toISOString(),
        to: to.toISOString(),
        days,
        totals: totalsOf(now),
        previous: totalsOf(before),
        openAnomalies: openCount[0]?.n ?? 0,
        pendingApproval: pendingCount[0]?.n ?? 0,
        vehicles: vehicleRows
          .map((v) => {
            const t = now.tripsByVehicle.find((r) => r.id === v.id);
            const f = now.fuelByVehicle.find((r) => r.id === v.id);
            const m = efficiency(Number(t?.km ?? 0), Number(f?.litres ?? 0), Number(f?.cost ?? 0), days);
            return {
              ...m,
              vehicle: { id: v.id, registrationNumber: v.reg, vehicleType: v.type },
              vendor: { id: v.vendorId, name: v.vendorName },
              trips: t?.n ?? 0,
              abnormal: m.kmPerLitre !== null && m.distanceKm >= 100 && isAbnormalMileage(m.kmPerLitre, v.type),
              anomalies: anomalyRows.find((a) => a.id === v.id)?.n ?? 0,
            };
          })
          .sort((a, b) => (b.kmPerLitre ?? -1) - (a.kmPerLitre ?? -1)),
        drivers: driverRows
          .map((d) => {
            const t = now.tripsByDriver.find((r) => r.id === d.id);
            const f = now.fuelByDriver.find((r) => r.id === d.id);
            return { ...efficiency(Number(t?.km ?? 0), Number(f?.litres ?? 0), Number(f?.cost ?? 0), days), driver: { id: d.id, name: d.name }, vendor: { id: d.vendorId, name: d.vendorName }, trips: t?.n ?? 0 };
          })
          .sort((a, b) => (b.kmPerLitre ?? -1) - (a.kmPerLitre ?? -1)),
        trend,
      };
    });
  }

  // ── internals ──

  private async flagsFor(tx: Transaction, vehicleId: string, at: Date, litres: number, price: number | null, odometerKm: number | null, capacity: number | null, excludeId?: string): Promise<FuelFlag[]> {
    const [last] = await tx
      .select({ odometer: fuelTransactions.odometerKm })
      .from(fuelTransactions)
      .where(
        and(
          eq(fuelTransactions.vehicleId, vehicleId),
          eq(fuelTransactions.status, "approved"),
          isNull(fuelTransactions.deletedAt),
          lt(fuelTransactions.filledAt, at),
          sql`${fuelTransactions.odometerKm} is not null`,
          ...(excludeId ? [ne(fuelTransactions.id, excludeId)] : []),
        ),
      )
      .orderBy(desc(fuelTransactions.filledAt))
      .limit(1);
    const [typical] = await tx
      .select({ price: sql<string | null>`avg(${fuelTransactions.pricePerLitre})` })
      .from(fuelTransactions)
      .where(and(eq(fuelTransactions.status, "approved"), gte(fuelTransactions.filledAt, new Date(at.getTime() - 30 * 86_400_000)), lt(fuelTransactions.filledAt, at)));
    return fuelTransactionFlags({
      litres,
      pricePerLitre: price,
      odometerKm,
      capacityLitres: capacity,
      lastOdometerKm: last?.odometer ? Number(last.odometer) : null,
      typicalPrice: typical?.price ? Number(typical.price) : null,
    });
  }

  /** The vehicle's fuel sensor reported around this time (so a missing rise is meaningful). */
  private async sensorReportedAround(tx: Transaction, vehicleId: string, at: Date): Promise<boolean> {
    if (Date.now() - at.getTime() < 3600_000) return false; // readings may still arrive
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(telemetryPoints)
      .where(
        and(
          eq(telemetryPoints.vehicleId, vehicleId),
          gte(telemetryPoints.ts, new Date(at.getTime() - 2 * 3600_000)),
          lte(telemetryPoints.ts, new Date(at.getTime() + 2 * 3600_000)),
          sql`${telemetryPoints.fuelLevelPct} is not null`,
        ),
      );
    const hasSensor = (await tankCapacity(tx, vehicleId)) !== null;
    return hasSensor && (row?.n ?? 0) >= 4;
  }

  private async assertReceipt(tx: Transaction, fileId: string, vehicleId: string): Promise<void> {
    const f = (await tx.select().from(files).where(and(eq(files.id, fileId), isNull(files.deletedAt))))[0];
    if (!f || f.ownerType !== "vehicle" || f.ownerId !== vehicleId || f.status !== "uploaded") {
      throw Errors.validation([{ path: "receiptFileId", message: "Attach a receipt uploaded for this vehicle" }]);
    }
  }

  private async lock(tx: Transaction, actor: AuthContext, id: string): Promise<TxRow> {
    const filters: SQL[] = [eq(fuelTransactions.id, id), isNull(fuelTransactions.deletedAt)];
    if (actor.scope === "self") filters.push(await this.selfFilter(tx, actor));
    return found((await tx.select().from(fuelTransactions).where(and(...filters)).for("update"))[0], "Fuel record");
  }

  private async selfFilter(tx: Transaction, actor: AuthContext): Promise<SQL> {
    const me = (await tx.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, actor.userId)))[0];
    return me ? eq(fuelTransactions.driverId, me.id) : sql`false`;
  }

  private async enrich(tx: Transaction, rows: TxRow[]): Promise<FuelTransactionItem[]> {
    if (!rows.length) return [];
    const pick = (f: (r: TxRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x)), NONE];
    const [vehicleRows, vendorRows, driverRows, tripRows, fileRows] = await inOrder([
      tx.select({ id: vehicles.id, reg: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, pick((r) => r.vehicleId))),
      tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, pick((r) => r.vendorId))),
      tx.select({ id: drivers.id, name: drivers.name }).from(drivers).where(inArray(drivers.id, pick((r) => r.driverId))),
      tx.select({ id: trips.id, code: trips.code }).from(trips).where(inArray(trips.id, pick((r) => r.tripId))),
      tx.select({ id: files.id, name: files.fileName }).from(files).where(inArray(files.id, pick((r) => r.receiptFileId))),
    ]);
    return rows.map((r) => {
      const driver = driverRows.find((d) => d.id === r.driverId);
      const file = fileRows.find((f) => f.id === r.receiptFileId);
      return {
        id: r.id,
        vehicle: { id: r.vehicleId, registrationNumber: vehicleRows.find((v) => v.id === r.vehicleId)?.reg ?? "—" },
        vendor: { id: r.vendorId, name: vendorRows.find((v) => v.id === r.vendorId)?.name ?? "—" },
        driver: driver ? { id: driver.id, name: driver.name } : null,
        tripId: r.tripId,
        tripCode: tripRows.find((t) => t.id === r.tripId)?.code ?? null,
        filledAt: r.filledAt.toISOString(),
        litres: r.litres,
        pricePerLitre: r.pricePerLitre,
        totalCost: r.totalCost,
        fuelType: r.fuelType,
        stationName: r.stationName,
        odometerKm: r.odometerKm,
        fullTank: r.fullTank,
        paymentMode: r.paymentMode as FuelTransactionItem["paymentMode"],
        billNumber: r.billNumber,
        source: r.source as FuelTransactionItem["source"],
        receipt: file ? { id: file.id, fileName: file.name } : null,
        status: r.status as FuelTransactionItem["status"],
        approvedAt: r.approvedAt?.toISOString() ?? null,
        rejectReason: r.rejectReason,
        flags: r.flags as string[],
        sensorVerified: !!r.fuelEventId,
        notes: r.notes,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }
}

function eventItem(e: EventRow, reg: string, vendorName: string): FuelEventItem {
  return {
    id: e.id,
    type: e.type as FuelEventItem["type"],
    vehicle: { id: e.vehicleId, registrationNumber: reg },
    vendor: { id: e.vendorId, name: vendorName },
    tripId: e.tripId,
    detectedAt: e.detectedAt.toISOString(),
    litresBefore: e.litresBefore,
    litresAfter: e.litresAfter,
    deltaLitres: e.deltaLitres,
    stationary: e.stationary,
    latitude: e.latitude,
    longitude: e.longitude,
    transactionId: e.transactionId,
    status: e.status as FuelEventItem["status"],
    resolution: e.resolution,
    resolvedAt: e.resolvedAt?.toISOString() ?? null,
    details: e.details as Record<string, unknown>,
  };
}

