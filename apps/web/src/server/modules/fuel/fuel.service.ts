import "server-only";
import type { EfficiencyResponse, FuelEventItem, FuelTransactionInput, FuelTransactionItem, FuelTransactionUpdate, Page } from "@vms/contracts";
import { efficiency, type FuelFlag, fuelTransactionFlags, isAbnormalMileage, uuidv7, compareDecimals, fixed, fixedOrNull, multiply, sumDecimals } from "@vms/domain";
import type { Document, Filter, UpdateFilter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, type Doc, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, definedOnly, found } from "@/server/core/query";
import { tenantSettings } from "@/server/core/tenant-settings";
import { postAutomatic } from "@/server/modules/finance/postings";

// Port of apps/api/src/modules/fuel/fuel.service.ts.

export interface TxRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  driverId: string | null;
  tripId: string | null;
  filledAt: Date;
  litres: string;
  pricePerLitre: string | null;
  totalCost: string;
  fuelType: string;
  stationName: string | null;
  supplierId: string | null;
  odometerKm: string | null;
  fullTank: boolean;
  paymentMode: string;
  billNumber: string | null;
  /** The fleet card the fill was paid with (entered from a bunk statement). */
  cardId?: string | null;
  cardNumber?: string | null;
  /** manual | bill | sensor */
  source: string;
  receiptFileId: string | null;
  status: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  rejectReason: string | null;
  flags: string[];
  fuelEventId: string | null;
  latitude: number | null;
  longitude: number | null;
  notes: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
}

export interface EventRow extends Doc {
  id: string;
  tenantId: string;
  vendorId: string;
  vehicleId: string;
  tripId: string | null;
  /** refill | drop | refill_without_bill | bill_without_refill | abnormal_mileage */
  type: string;
  detectedAt: Date;
  litresBefore: string | null;
  litresAfter: string | null;
  deltaLitres: string | null;
  stationary: boolean | null;
  latitude: number | null;
  longitude: number | null;
  transactionId: string | null;
  status: string;
  resolution: string | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  details: Record<string, unknown>;
}

const NOTHING: Filter<Doc> = { _id: { $exists: false } };

/** AND of conditions (the old `and(...filters)`); keeps repeated fields from overwriting each other. */
function all<T extends Document>(conds: Filter<T>[]): Filter<T> {
  return conds.length ? ({ $and: conds } as Filter<T>) : {};
}

/** Decimal128 / number / string from an aggregation → decimal string (null stays null). */
const dec = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** `(at, id) < (cursorAt, cursorId)` keyset condition. */
function before(field: string, cursor: string): Filter<Doc> {
  const [at, id] = cursor.split("|");
  const t = new Date(at!);
  return { $or: [{ [field]: { $lt: t } }, { [field]: t, _id: { $lt: id } }] };
}

const FUEL_TYPES = ["diesel", "petrol", "cng", "lng", "electric"];

/**
 * The CHECK constraints of fuel_transactions (fuel_tx_litres_ck, fuel_tx_cost_ck, fuel_tx_fuel_type_ck,
 * NOT NULL total_cost). A violation was an unhandled database error (500) before, and still is.
 */
function checkFuelRow(r: { litres?: string | null; totalCost?: string | null; fuelType?: string | null }): void {
  const violate = (c: string) => new Error(`new row for relation "fuel_transactions" violates check constraint "${c}"`);
  if (r.litres !== undefined && (r.litres === null || compareDecimals(r.litres, "0") <= 0 || compareDecimals(r.litres, "2000") > 0)) throw violate("fuel_tx_litres_ck");
  if (r.totalCost !== undefined && (r.totalCost === null || compareDecimals(r.totalCost, "0") < 0)) throw violate("fuel_tx_cost_ck");
  if (r.fuelType !== undefined && !FUEL_TYPES.includes(String(r.fuelType))) throw violate("fuel_tx_fuel_type_ck");
}

/** An approved fill is a fuel expense of its vehicle (GST does not apply to diesel and petrol). */
async function postFuel(f: TxRow): Promise<void> {
  await postAutomatic({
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

/** Tank capacity: from the installed fuel sensor, else the vehicle record. */
export async function tankCapacity(vehicleId: string): Promise<number | null> {
  // device_assignments ⋈ devices (both under their own policies, like the old inner join)
  const assignments = await col("device_assignments").find({ vehicleId, deviceKind: "fuel_sensor", endsAt: null }).toArray();
  if (assignments.length) {
    const devices = await col("devices")
      .find({ _id: { $in: assignments.map((a) => String(a.deviceId)) } })
      .toArray();
    const sensor = assignments.map((a) => devices.find((d) => d._id === a.deviceId)).find((d) => !!d);
    if (sensor?.tankCapacityLitres) return Number(sensor.tankCapacityLitres);
  }
  const v = await col("vehicles").findOne({ _id: vehicleId });
  return v?.tankCapacityLitres ? Number(v.tankCapacityLitres) : null;
}

/**
 * Link a fill and a sensor-detected refill of the same vehicle: within 3 hours and the litres
 * agreeing within 15 % (at least 15 L). Called from both sides, whichever arrives second.
 */
export async function matchRefill(vehicleId: string, at: Date, litres: number, side: { transactionId?: string; eventId?: string }): Promise<string | null> {
  const window = [new Date(at.getTime() - 3 * 3600_000), new Date(at.getTime() + 3 * 3600_000)] as const;
  const tolerance = Math.max(15, litres * 0.15);
  if (side.transactionId) {
    const candidates = await col<EventRow>("fuel_events")
      .find({ vehicleId, type: { $in: ["refill", "refill_without_bill"] }, status: "open", detectedAt: { $gte: window[0], $lte: window[1] } })
      .toArray();
    const best = candidates
      .filter((e) => Math.abs(Number(e.deltaLitres) - litres) <= tolerance)
      .sort((a, b) => Math.abs(a.detectedAt.getTime() - at.getTime()) - Math.abs(b.detectedAt.getTime() - at.getTime()))[0];
    if (!best) return null;
    await col<EventRow>("fuel_events").updateOne({ _id: best._id }, { $set: { type: "refill", status: "matched", transactionId: side.transactionId } });
    await col<TxRow>("fuel_transactions").updateOne({ _id: side.transactionId }, { $set: { fuelEventId: best.id } });
    return best.id;
  }
  const candidates = await col<TxRow>("fuel_transactions")
    .find({ vehicleId, fuelEventId: null, deletedAt: null, status: { $ne: "rejected" }, filledAt: { $gte: window[0], $lte: window[1] } }, { sort: { _id: 1 } })
    .toArray();
  const best = candidates.find((t) => Math.abs(Number(t.litres) - litres) <= tolerance);
  if (!best) return null;
  await col<TxRow>("fuel_transactions").updateOne({ _id: best._id }, { $set: { fuelEventId: side.eventId! }, $pull: { flags: "no_sensor_rise" } } as unknown as UpdateFilter<TxRow>);
  await col<EventRow>("fuel_events").updateOne({ _id: side.eventId! }, { $set: { status: "matched", transactionId: best.id } });
  // A "bill without refill" raised for this fill is now explained.
  await col<EventRow>("fuel_events").updateMany(
    { transactionId: best.id, type: "bill_without_refill", status: "open" },
    { $set: { status: "explained", resolution: "Sensor refill detected later" } },
  );
  return best.id;
}

type ListQuery = { vehicleId?: string; vendorId?: string; driverId?: string; status?: string; source?: string; from?: string; to?: string; flagged?: string; cursor?: string; limit: number };

export class FuelService {
  // ── transactions ──

  async list(actor: AuthContext, q: ListQuery): Promise<Page<FuelTransactionItem>> {
    const filters: Filter<TxRow>[] = [{ deletedAt: null }];
    if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
    if (q.vendorId) filters.push({ vendorId: q.vendorId });
    if (q.driverId) filters.push({ driverId: q.driverId });
    if (q.status) filters.push({ status: q.status });
    if (q.source) filters.push({ source: q.source });
    if (q.from) filters.push({ filledAt: { $gte: new Date(q.from) } });
    if (q.to) filters.push({ filledAt: { $lt: new Date(q.to) } });
    if (q.flagged === "true") filters.push({ "flags.0": { $exists: true } });
    if (actor.scope === "self") filters.push(await this.selfFilter(actor));
    if (q.cursor) filters.push(before("filledAt", q.cursor) as Filter<TxRow>);
    const rows = await col<TxRow>("fuel_transactions")
      .find(all(filters), { sort: { filledAt: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await this.enrich(page), nextCursor: rows.length > q.limit && last ? `${last.filledAt.toISOString()}|${last.id}` : null };
  }

  async get(actor: AuthContext, id: string): Promise<FuelTransactionItem> {
    return found((await this.loadMany(actor, [id]))[0], "Fuel record");
  }

  async loadMany(actor: AuthContext, ids: string[], options: { withinDays?: number } = {}): Promise<FuelTransactionItem[]> {
    if (!ids.length) return [];
    const filters: Filter<TxRow>[] = [{ _id: { $in: ids } }, { deletedAt: null }];
    if (options.withinDays) filters.push({ filledAt: { $gt: new Date(Date.now() - options.withinDays * 86_400_000) } });
    if (actor.scope === "self") filters.push(await this.selfFilter(actor));
    return this.enrich(await col<TxRow>("fuel_transactions").find(all(filters)).toArray());
  }

  /** `importBatchId`: the Excel import that created the fill, so undoing the import withdraws it. `card`: the fleet card of a statement line. */
  async create(actor: AuthContext, input: FuelTransactionInput, origin: { importBatchId?: string; card?: { id: string | null; number: string } } = {}): Promise<FuelTransactionItem> {
    const id = input.id ?? uuidv7();
    await tx(async () => {
      const vehicle = found(await col("vehicles").findOne({ _id: input.vehicleId, deletedAt: null }), "Vehicle");
      const vehicleId = String(vehicle._id);
      const vendorId = String(vehicle.vendorId);
      const filledAt = new Date(input.filledAt);
      if (filledAt.getTime() > Date.now() + 5 * 60_000) throw Errors.validation([{ path: "filledAt", message: "The fill cannot be in the future" }]);
      const currentDriver = ((await col("vehicle_driver_assignments").findOne({ vehicleId, endsAt: null }))?.driverId as string | undefined) ?? undefined;
      let driverId: string | null = currentDriver ?? null;
      if (actor.scope === "self") {
        const me = await col("drivers").findOne({ userId: actor.userId });
        if (!me) throw Errors.forbidden("Your account is not linked to a driver.");
        const onTrip = await col("trips").findOne({ vehicleId, driverId: me._id });
        if (currentDriver !== me._id && !onTrip) throw Errors.forbidden("You can record fuel only for the vehicle you drive.");
        driverId = String(me._id);
      }
      const litres = Number(input.litres);
      const price = input.pricePerLitre ? Number(input.pricePerLitre) : null;
      // Money stays exact: litres × price is computed on the decimal strings.
      const total = input.totalCost ? fixed(input.totalCost, 2) : price !== null ? multiply(input.litres, input.pricePerLitre!, 2) : null;
      if (total === null) throw Errors.validation([{ path: "totalCost", message: "Enter the price per litre or the total" }]);
      const capacity = await tankCapacity(vehicleId);
      if (capacity && litres > capacity * 1.5) throw Errors.validation([{ path: "litres", message: `More than the ${capacity} L tank can hold` }]);
      if (input.receiptFileId) await this.assertReceipt(input.receiptFileId, vehicleId);
      await this.assertNotDuplicate(id, vehicleId, filledAt, litres, input.billNumber ?? null, input.allowDuplicate ?? false);
      const tripId = await this.tripFor(vehicleId, vendorId, input.tripId ?? null, filledAt);
      const flags: string[] = await this.flagsFor(vehicleId, filledAt, litres, price, input.odometerKm ? Number(input.odometerKm) : null, capacity);
      // Clean fills recorded by an approver need no second look.
      const status = actor.permissions.has("fuel.approve") && actor.scope !== "self" && !flags.length ? "approved" : "pending";
      const row = {
        id,
        tenantId: actor.tenantId!,
        vendorId,
        vehicleId,
        driverId,
        tripId,
        filledAt,
        litres: fixed(input.litres, 2),
        pricePerLitre: fixedOrNull(input.pricePerLitre || null, 2),
        totalCost: total,
        fuelType: input.fuelType ?? (vehicle.fuelType as string | null) ?? "diesel",
        stationName: input.stationName ?? null,
        supplierId: input.supplierId ?? null,
        odometerKm: fixedOrNull(input.odometerKm, 1),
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
        ...(origin.importBatchId ? { importBatchId: origin.importBatchId } : {}),
        ...(origin.card ? { cardId: origin.card.id, cardNumber: origin.card.number } : {}),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      };
      checkFuelRow(row);
      await col<TxRow>("fuel_transactions").insertOne(row);
      if (status === "approved") await postFuel((await col<TxRow>("fuel_transactions").findOne({ _id: id }))!);
      const matched = await matchRefill(vehicleId, filledAt, litres, { transactionId: id });
      if (!matched && (await this.sensorReportedAround(vehicleId, filledAt))) {
        await col<TxRow>("fuel_transactions").updateOne({ _id: id }, { $push: { flags: "no_sensor_rise" } } as unknown as UpdateFilter<TxRow>);
        await col<EventRow>("fuel_events").insertOne({
          id: uuidv7(),
          tenantId: actor.tenantId!,
          vendorId,
          vehicleId,
          tripId,
          type: "bill_without_refill",
          detectedAt: filledAt,
          deltaLitres: fixed(input.litres, 1),
          transactionId: id,
          details: { billNumber: input.billNumber ?? null, stationName: input.stationName ?? null },
        });
        await eventsService.emit({ type: "fuel.anomaly", aggregateType: "vehicle", aggregateId: vehicleId, vendorId, payload: { kind: "bill_without_refill", transactionId: id, litres } });
      }
      await auditService.record({ action: "fuel.recorded", entityType: "fuel_transaction", entityId: id, after: { vehicleId, litres, total: Number(total), flags } });
      await eventsService.emit({ type: "fuel.recorded", aggregateType: "vehicle", aggregateId: vehicleId, vendorId, payload: { transactionId: id, litres, totalCost: total, status } });
    });
    return this.get(actor, id);
  }

  /**
   * The trip a fill belongs to. A chosen trip must be this vehicle's and vendor's, and not
   * cancelled or aborted. Otherwise the vehicle's trip that was under way at the fill (from its
   * start to its arrival, or to completion when no arrival was recorded), or none.
   */
  private async tripFor(vehicleId: string, vendorId: string, chosen: string | null, filledAt: Date): Promise<string | null> {
    if (chosen) {
      const t = await col("trips").findOne({ _id: chosen, deletedAt: null }, { projection: { vehicleId: 1, vendorId: 1, status: 1 } });
      if (!t || t.vehicleId !== vehicleId || t.vendorId !== vendorId || ["cancelled", "aborted"].includes(t.status as string)) {
        throw Errors.validation([{ path: "tripId", message: "Choose a trip of this vehicle that was not cancelled" }]);
      }
      return t._id as string;
    }
    const during = await col("trips").findOne(
      {
        vehicleId,
        deletedAt: null,
        status: { $nin: ["cancelled", "aborted"] },
        startedAt: { $lte: filledAt },
        $expr: { $gte: [{ $ifNull: ["$arrivedAt", { $ifNull: ["$completedAt", filledAt] }] }, filledAt] },
      },
      { sort: { startedAt: -1 }, projection: { _id: 1 } },
    );
    return (during?._id as string | undefined) ?? null;
  }

  async update(actor: AuthContext, id: string, input: FuelTransactionUpdate): Promise<FuelTransactionItem> {
    await tx(async () => {
      const current = await this.lock(actor, id);
      assertVersion(current, input.version);
      if (current.status !== "pending") throw Errors.conflict("Only pending fuel records can be edited.");
      const { version: _version, filledAt, ...rest } = input;
      const patch: Partial<TxRow> = { ...(definedOnly(rest) as Partial<TxRow>), ...(filledAt ? { filledAt: new Date(filledAt) } : {}) };
      // numeric(p, s) columns store the value at their scale
      if (typeof patch.litres === "string") patch.litres = fixed(patch.litres, 2);
      if (typeof patch.pricePerLitre === "string") patch.pricePerLitre = fixed(patch.pricePerLitre, 2);
      if (typeof patch.totalCost === "string") patch.totalCost = fixed(patch.totalCost, 2);
      if (typeof patch.odometerKm === "string") patch.odometerKm = fixed(patch.odometerKm, 1);
      const litresText = patch.litres ?? current.litres;
      const litres = Number(litresText);
      const priceText = patch.pricePerLitre !== undefined ? patch.pricePerLitre : current.pricePerLitre ? current.pricePerLitre : null;
      const price = priceText === null ? null : Number(priceText);
      if (input.totalCost === undefined && price !== null && (input.litres || input.pricePerLitre)) patch.totalCost = multiply(litresText, priceText!, 2);
      if (input.receiptFileId) await this.assertReceipt(input.receiptFileId, current.vehicleId);
      if (input.tripId) patch.tripId = await this.tripFor(current.vehicleId, current.vendorId, input.tripId, patch.filledAt ?? current.filledAt);
      const capacity = await tankCapacity(current.vehicleId);
      const keep = current.flags.filter((f) => f === "no_sensor_rise");
      patch.flags = [...(await this.flagsFor(current.vehicleId, patch.filledAt ?? current.filledAt, litres, price, Number(patch.odometerKm ?? current.odometerKm ?? NaN) || null, capacity, id)), ...keep];
      checkFuelRow({ litres: patch.litres, totalCost: patch.totalCost, fuelType: patch.fuelType });
      await col<TxRow>("fuel_transactions").updateOne({ _id: id }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
      await auditService.record({ action: "fuel.updated", entityType: "fuel_transaction", entityId: id, after: { fields: Object.keys(definedOnly(rest)) } });
    });
    return this.get(actor, id);
  }

  async decide(actor: AuthContext, id: string, decision: "approve" | "reject", input: { reason?: string; version: number }): Promise<FuelTransactionItem> {
    await tx(async () => {
      const current = await this.lock(actor, id);
      assertVersion(current, input.version);
      if (current.status !== "pending") throw Errors.conflict(`This fuel record was already ${current.status}.`);
      await col<TxRow>("fuel_transactions").updateOne(
        { _id: id },
        {
          $set: {
            status: decision === "approve" ? "approved" : "rejected",
            approvedBy: actor.userId,
            approvedAt: new Date(),
            rejectReason: decision === "reject" ? input.reason! : null,
            updatedBy: actor.userId,
          },
          $inc: bumpVersion,
        },
      );
      if (decision === "approve") await postFuel({ ...current, status: "approved" });
      await auditService.record({ action: decision === "approve" ? "fuel.approved" : "fuel.rejected", entityType: "fuel_transaction", entityId: id, after: { reason: input.reason ?? null } });
      await eventsService.emit({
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

  async listEvents(q: { vehicleId?: string; status?: string; type?: string; open?: string; cursor?: string; limit: number }): Promise<Page<FuelEventItem>> {
    const filters: Filter<EventRow>[] = [];
    if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
    if (q.status) filters.push({ status: q.status });
    if (q.type) filters.push({ type: q.type });
    // "Open" anomalies: everything unresolved except refills still waiting for their bill (a few hours).
    if (q.open === "true") filters.push({ status: "open" }, { type: { $ne: "refill" } });
    if (q.cursor) filters.push(before("detectedAt", q.cursor) as Filter<EventRow>);
    const rows = await this.joinEvents(
      await col<EventRow>("fuel_events")
        .find(all(filters), { sort: { detectedAt: -1, _id: -1 }, limit: q.limit + 1 })
        .toArray(),
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map(({ e, reg, vendorName }) => eventItem(e, reg, vendorName)), nextCursor: rows.length > q.limit && last ? `${last.e.detectedAt.toISOString()}|${last.e.id}` : null };
  }

  async resolveEvent(actor: AuthContext, id: string, input: { outcome: "explained" | "confirmed"; resolution: string }): Promise<FuelEventItem> {
    return tx(async () => {
      const e = found(await col<EventRow>("fuel_events").findOne({ _id: id }), "Fuel event");
      if (e.status !== "open") throw Errors.conflict("This event is already resolved.");
      await col<EventRow>("fuel_events").updateOne({ _id: id }, { $set: { status: input.outcome, resolution: input.resolution, resolvedBy: actor.userId, resolvedAt: new Date() } });
      await auditService.record({ action: "fuel.event_resolved", entityType: "fuel_event", entityId: id, after: input });
      const [row] = await this.joinEvents([(await col<EventRow>("fuel_events").findOne({ _id: id }))!]);
      return eventItem(row!.e, row!.reg, row!.vendorName);
    });
  }

  // ── efficiency ──

  /**
   * Mileage over a period: distance of trips completed in it (validated GPS or odometer) over the
   * fuel filled in it (approved or awaiting approval: approval is about payment, the fuel was used); cost per km likewise. Per vehicle, per driver, daily trend, and
   * the previous period of the same length for comparison.
   */
  async efficiency(q: { from: string; to: string; vendorId?: string; vehicleId?: string }): Promise<EfficiencyResponse> {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (to <= from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    if (to.getTime() - from.getTime() > 400 * 86_400_000) throw Errors.validation([{ path: "to", message: "Choose at most 400 days" }]);
    const days = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86_400_000));
    const settings = await tenantSettings();
    const scope: Filter<Doc> = { ...(q.vendorId ? { vendorId: q.vendorId } : {}), ...(q.vehicleId ? { vehicleId: q.vehicleId } : {}) };
    const tripsIn = (a: Date, b: Date): Filter<Doc> => ({ status: "completed", completedAt: { $gte: a, $lt: b }, deletedAt: null, ...scope });
    const fuelIn = (a: Date, b: Date): Filter<Doc> => ({ status: { $ne: "rejected" }, filledAt: { $gte: a, $lt: b }, deletedAt: null, ...scope });

    type TripAgg = { id: string | null; km: string | null; n: number };
    type FuelAgg = { id: string | null; litres: string | null; cost: string | null };
    const tripsBy = async (field: string, a: Date, b: Date): Promise<TripAgg[]> =>
      (
        await col("trips").aggregate([
          { $match: tripsIn(a, b) },
          { $group: { _id: `$${field}`, km: { $sum: { $toDecimal: "$actualDistanceKm" } }, n: { $sum: 1 } } },
        ])
      ).map((r) => ({ id: (r._id as string | null) ?? null, km: dec(r.km), n: Number(r.n) }));
    const fuelBy = async (field: string, a: Date, b: Date): Promise<FuelAgg[]> =>
      (
        await col("fuel_transactions").aggregate([
          { $match: fuelIn(a, b) },
          { $group: { _id: `$${field}`, litres: { $sum: { $toDecimal: "$litres" } }, cost: { $sum: { $toDecimal: "$totalCost" } } } },
        ])
      ).map((r) => ({ id: (r._id as string | null) ?? null, litres: dec(r.litres), cost: dec(r.cost) }));

    // Read-only and outside a transaction, so the eight aggregations can run at once.
    const period = async (a: Date, b: Date) => {
      const [tripsByVehicle, fuelByVehicle, tripsByDriver, fuelByDriver] = await Promise.all([tripsBy("vehicleId", a, b), fuelBy("vehicleId", a, b), tripsBy("driverId", a, b), fuelBy("driverId", a, b)]);
      return { tripsByVehicle, fuelByVehicle, tripsByDriver, fuelByDriver };
    };
    const [now, prev] = await Promise.all([period(from, to), period(new Date(from.getTime() - (to.getTime() - from.getTime())), from)]);
    const sum = (rows: { km?: string | null; litres?: string | null; cost?: string | null }[], k: "km" | "litres" | "cost") => Number(sumDecimals(rows.map((r) => r[k] ?? null)));
    const totalsOf = (p: typeof now) => efficiency(sum(p.tripsByVehicle, "km"), sum(p.fuelByVehicle, "litres"), sum(p.fuelByVehicle, "cost"), days);

    const vehicleIds = [...new Set([...now.tripsByVehicle, ...now.fuelByVehicle].map((r) => r.id).filter((x): x is string => !!x))];
    const driverIds = [...new Set([...now.tripsByDriver, ...now.fuelByDriver].map((r) => r.id).filter((x): x is string => !!x))];

    const vehicleDocs = vehicleIds.length ? await col("vehicles").find({ _id: { $in: vehicleIds } }).toArray() : [];
    const driverDocs = driverIds.length ? await col("drivers").find({ _id: { $in: driverIds } }).toArray() : [];
    const vendorIds = [...new Set([...vehicleDocs, ...driverDocs].map((r) => String(r.vendorId)))];
    const vendorDocs = vendorIds.length ? await col("vendors").find({ _id: { $in: vendorIds } }).toArray() : [];
    const vendorName = (vid: unknown) => vendorDocs.find((v) => v._id === vid)?.name as string | undefined;
    // inner joins with vendors
    const vehicleRows = vehicleDocs
      .filter((v) => vendorName(v.vendorId) !== undefined)
      .map((v) => ({ id: String(v._id), reg: String(v.registrationNumber), type: String(v.vehicleType), vendorId: String(v.vendorId), vendorName: vendorName(v.vendorId)! }));
    const driverRows = driverDocs
      .filter((d) => vendorName(d.vendorId) !== undefined)
      .map((d) => ({ id: String(d._id), name: String(d.name), vendorId: String(d.vendorId), vendorName: vendorName(d.vendorId)! }));

    const anomalyRows = (
      await col("fuel_events").aggregate([
        { $match: { detectedAt: { $gte: from, $lt: to }, type: { $ne: "refill" }, status: { $ne: "explained" } } },
        { $group: { _id: "$vehicleId", n: { $sum: 1 } } },
      ])
    ).map((r) => ({ id: r._id as string, n: Number(r.n) }));
    const openCount = await col("fuel_events").countDocuments({
      status: "open",
      type: { $ne: "refill" },
      ...(q.vendorId ? { vendorId: q.vendorId } : {}),
      ...(q.vehicleId ? { vehicleId: q.vehicleId } : {}),
    });
    const pendingCount = await col("fuel_transactions").countDocuments({ status: "pending", deletedAt: null, ...scope });
    const dayOf = (field: string) => ({ $dateToString: { format: "%Y-%m-%d", date: `$${field}`, timezone: settings.timezone } });
    const trendFuel = (
      await col("fuel_transactions").aggregate([
        { $match: { status: { $ne: "rejected" }, deletedAt: null, filledAt: { $gte: from, $lt: to }, ...scope } },
        { $group: { _id: dayOf("filledAt"), litres: { $sum: { $toDecimal: "$litres" } }, cost: { $sum: { $toDecimal: "$totalCost" } } } },
      ])
    ).map((r) => ({ day: String(r._id), litres: dec(r.litres), cost: dec(r.cost) }));
    const trendTrips = (
      await col("trips").aggregate([
        { $match: { status: "completed", deletedAt: null, completedAt: { $gte: from, $lt: to }, ...scope } },
        { $group: { _id: dayOf("completedAt"), km: { $sum: { $toDecimal: "$actualDistanceKm" } } } },
      ])
    ).map((r) => ({ day: String(r._id), km: dec(r.km) }));

    const trend: EfficiencyResponse["trend"] = [];
    for (let d = 0; d < days; d++) {
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: settings.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(from.getTime() + d * 86_400_000 + 3600_000));
      if (trend.some((t) => t.date === date)) continue;
      const f = trendFuel.find((r) => r.day === date);
      const t = trendTrips.find((r) => r.day === date);
      trend.push({ date, litres: Math.round(Number(f?.litres ?? 0) * 10) / 10, cost: Math.round(Number(f?.cost ?? 0)), distanceKm: Math.round(Number(t?.km ?? 0)) });
    }

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      days,
      totals: totalsOf(now),
      previous: totalsOf(prev),
      openAnomalies: openCount,
      pendingApproval: pendingCount,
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
  }

  // ── internals ──

  private async flagsFor(vehicleId: string, at: Date, litres: number, price: number | null, odometerKm: number | null, capacity: number | null, excludeId?: string): Promise<FuelFlag[]> {
    const last = await col<TxRow>("fuel_transactions").findOne(
      { vehicleId, status: "approved", deletedAt: null, filledAt: { $lt: at }, odometerKm: { $ne: null }, ...(excludeId ? { _id: { $ne: excludeId } } : {}) },
      { sort: { filledAt: -1 } },
    );
    const [typical] = await col("fuel_transactions").aggregate([
      { $match: { status: "approved", filledAt: { $gte: new Date(at.getTime() - 30 * 86_400_000), $lt: at } } },
      { $group: { _id: null, price: { $avg: { $toDecimal: "$pricePerLitre" } } } },
    ]);
    const typicalPrice = dec(typical?.price);
    return fuelTransactionFlags({
      litres,
      pricePerLitre: price,
      odometerKm,
      capacityLitres: capacity,
      lastOdometerKm: last?.odometerKm ? Number(last.odometerKm) : null,
      typicalPrice: typicalPrice ? Number(typicalPrice) : null,
    });
  }

  /**
   * Stop the same bill being entered twice (Excel + AppSheet habits): a bill number already on file
   * is refused; the same truck with the same litres within 3 hours is refused unless the person
   * confirms it is a separate fill. A rejected fill does not count; a replay of the same id does not either.
   */
  private async assertNotDuplicate(id: string, vehicleId: string, at: Date, litres: number, billNumber: string | null, allow: boolean): Promise<void> {
    if (billNumber) {
      const same = await col("fuel_transactions").findOne({ _id: { $ne: id }, billNumber, status: { $ne: "rejected" } }, { projection: { vehicleId: 1, filledAt: 1 } });
      if (same) {
        const v = await col("vehicles").findOne({ _id: same.vehicleId as string }, { projection: { registrationNumber: 1 } });
        throw Errors.validation([{ path: "billNumber", message: `Bill ${billNumber} is already recorded (${(v?.registrationNumber as string) ?? "another vehicle"}, ${(same.filledAt as Date).toLocaleDateString("en-IN")}).` }]);
      }
    }
    if (allow) return;
    const window = 3 * 3_600_000;
    const near = await col("fuel_transactions")
      .find({ _id: { $ne: id }, vehicleId, status: { $ne: "rejected" }, filledAt: { $gte: new Date(at.getTime() - window), $lte: new Date(at.getTime() + window) } }, { projection: { litres: 1, filledAt: 1 } })
      .toArray();
    const twin = near.find((n) => Math.abs(Number(n.litres) - litres) < 1);
    if (twin) {
      const when = (twin.filledAt as Date).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
      throw Errors.conflict(`Looks like the same fill: ${Number(twin.litres)} L at ${when} is already recorded for this truck. If it really is a second fill, tick "Separate fill" and save again.`);
    }
  }

  /** The vehicle's fuel sensor reported around this time (so a missing rise is meaningful). */
  private async sensorReportedAround(vehicleId: string, at: Date): Promise<boolean> {
    if (Date.now() - at.getTime() < 3600_000) return false; // readings may still arrive
    const n = await col("telemetry_points").countDocuments({
      vehicleId,
      ts: { $gte: new Date(at.getTime() - 2 * 3600_000), $lte: new Date(at.getTime() + 2 * 3600_000) },
      fuelLevelPct: { $ne: null },
    });
    const hasSensor = (await tankCapacity(vehicleId)) !== null;
    return hasSensor && n >= 4;
  }

  private async assertReceipt(fileId: string, vehicleId: string): Promise<void> {
    const f = await col("files").findOne({ _id: fileId, deletedAt: null });
    if (!f || f.ownerType !== "vehicle" || f.ownerId !== vehicleId || f.status !== "uploaded") {
      throw Errors.validation([{ path: "receiptFileId", message: "Attach a receipt uploaded for this vehicle" }]);
    }
  }

  /** The old SELECT … FOR UPDATE: read inside the caller's transaction. */
  private async lock(actor: AuthContext, id: string): Promise<TxRow> {
    const filters: Filter<TxRow>[] = [{ _id: id }, { deletedAt: null }];
    if (actor.scope === "self") filters.push(await this.selfFilter(actor));
    return found(await col<TxRow>("fuel_transactions").findOne(all(filters)), "Fuel record");
  }

  private async selfFilter(actor: AuthContext): Promise<Filter<TxRow>> {
    const me = await col("drivers").findOne({ userId: actor.userId });
    return me ? { driverId: String(me._id) } : (NOTHING as Filter<TxRow>);
  }

  private async enrich(rows: TxRow[]): Promise<FuelTransactionItem[]> {
    if (!rows.length) return [];
    const pick = (f: (r: TxRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x))];
    const byIds = async (name: string, ids: string[]) => (ids.length ? await col(name).find({ _id: { $in: ids } }).toArray() : []);
    const vehicleRows = await byIds("vehicles", pick((r) => r.vehicleId));
    const vendorRows = await byIds("vendors", pick((r) => r.vendorId));
    const driverRows = await byIds("drivers", pick((r) => r.driverId));
    const tripRows = await byIds("trips", pick((r) => r.tripId));
    const fileRows = await byIds("files", pick((r) => r.receiptFileId));
    return rows.map((r) => {
      const driver = driverRows.find((d) => d._id === r.driverId);
      const file = fileRows.find((f) => f._id === r.receiptFileId);
      return {
        id: r.id,
        vehicle: { id: r.vehicleId, registrationNumber: (vehicleRows.find((v) => v._id === r.vehicleId)?.registrationNumber as string | undefined) ?? "—" },
        vendor: { id: r.vendorId, name: (vendorRows.find((v) => v._id === r.vendorId)?.name as string | undefined) ?? "—" },
        driver: driver ? { id: String(driver._id), name: String(driver.name) } : null,
        tripId: r.tripId,
        tripCode: (tripRows.find((t) => t._id === r.tripId)?.code as string | undefined) ?? null,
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
        cardNumber: r.cardNumber ?? null,
        source: r.source as FuelTransactionItem["source"],
        receipt: file ? { id: String(file._id), fileName: String(file.fileName) } : null,
        status: r.status as FuelTransactionItem["status"],
        approvedAt: r.approvedAt?.toISOString() ?? null,
        rejectReason: r.rejectReason,
        flags: r.flags,
        sensorVerified: !!r.fuelEventId,
        notes: r.notes,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  /** fuel_events ⋈ vehicles ⋈ vendors (inner joins: rows whose vehicle or vendor is not visible drop out). */
  private async joinEvents(events: EventRow[]): Promise<{ e: EventRow; reg: string; vendorName: string }[]> {
    if (!events.length) return [];
    const vehicleIds = [...new Set(events.map((e) => e.vehicleId))];
    const vendorIds = [...new Set(events.map((e) => e.vendorId))];
    const vehicles = await col("vehicles").find({ _id: { $in: vehicleIds } }).toArray();
    const vendors = await col("vendors").find({ _id: { $in: vendorIds } }).toArray();
    const out: { e: EventRow; reg: string; vendorName: string }[] = [];
    for (const e of events) {
      const v = vehicles.find((x) => x._id === e.vehicleId);
      const n = vendors.find((x) => x._id === e.vendorId);
      if (v && n) out.push({ e, reg: String(v.registrationNumber), vendorName: String(n.name) });
    }
    return out;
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
    details: e.details,
  };
}

export const fuelService = new FuelService();
