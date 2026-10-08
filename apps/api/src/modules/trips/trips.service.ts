import { Injectable } from "@nestjs/common";
import type {
  AssignTripRequest,
  Page,
  StopActionRequest,
  SwapVehicleRequest,
  TrackResponse,
  TripActionName,
  TripDetail,
  TripInput,
  TripListItem,
  TripListQuery,
  TripStats,
  TripStopInput,
  TripUpdate,
} from "@vms/contracts";
import {
  alerts,
  branches,
  customerSites,
  customers,
  drivers,
  geofences,
  telemetryPoints,
  type Transaction,
  tripEvents,
  tripSegments,
  tripStops,
  trips,
  vehicleDriverAssignments,
  vehicleStates,
  vehicles,
  vendors,
} from "@vms/db";
import {
  CLOSED_TRIP_STATUSES,
  canSwapVehicle,
  drivenDistanceKm,
  nextTripStatus,
  pathLengthKm,
  ROAD_FACTOR,
  shortPlaceName,
  type RateType,
  type TripAction,
  type TripStatus,
  TripTransitionError,
  tripIncome,
  uuidv7,
} from "@vms/domain";
import type { Permission } from "@vms/permissions";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { type AuthContext, requestContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, definedOnly, found, inOrder, likeTerm } from "../../common/query";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";
import { assertBranchUsable } from "../fleet/vehicles.service";
import { postAutomatic } from "../finance/postings";
import { tripProgress } from "./trip-progress";

type TripRow = typeof trips.$inferSelect;
type StopRow = typeof tripStops.$inferSelect;

/** Permission needed for each lifecycle action (the route also requires it). */
export const ACTION_PERMISSION: Record<TripActionName, Permission> = {
  schedule: "trip.update",
  unassign: "trip.assign",
  dispatch: "trip.assign",
  start: "trip.start",
  arrive: "trip.complete",
  complete: "trip.complete",
  cancel: "trip.cancel",
  abort: "trip.cancel",
  hold: "trip.cancel",
  resume: "trip.cancel",
};

/** Domain event names (specification 14). */
const EVENT_NAMES: Record<TripAction, string> = {
  schedule: "trip.scheduled",
  assign: "trip.assigned",
  unassign: "trip.unassigned",
  dispatch: "trip.dispatched",
  start: "trip.started",
  arrive: "trip.arrived",
  complete: "trip.completed",
  cancel: "trip.cancelled",
  abort: "trip.aborted",
  hold: "trip.held",
  resume: "trip.resumed",
};

const NEEDS_REASON: TripAction[] = ["cancel", "abort", "hold"];
/** Fields that can still change once the trip is under way. */
const LATE_EDITABLE = new Set(["lrNumber", "ewayBillNumber", "expectedArrivalAt", "cargoDescription", "cargoWeightTonnes", "packages", "rateType", "rateAmount", "notes", "version"]);

export interface ActionOptions {
  at?: Date;
  reason?: string | null;
  odometerKm?: string | null;
  /** Who acted: the user, or the GPS engine. */
  source?: "user" | "gps" | "system";
  /** Extra details for the timeline (e.g. the geofence that detected the arrival). */
  details?: Record<string, unknown>;
}

@Injectable()
export class TripsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  // ── reads ──

  list(actor: AuthContext, query: TripListQuery & { limit: number }): Promise<Page<TripListItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(trips.deletedAt)];
      const history = query.view === "history" || query.view === "all";
      const sortKey = history
        ? sql`coalesce(${trips.completedAt}, ${trips.cancelledAt}, ${trips.plannedDepartureAt}, ${trips.createdAt})`
        : sql`coalesce(${trips.plannedDepartureAt}, ${trips.createdAt})`;
      if (query.view === "active") filters.push(inArray(trips.status, ["dispatched", "running", "arrived", "on_hold"]));
      if (query.view === "upcoming") filters.push(inArray(trips.status, ["draft", "scheduled", "assigned"]));
      if (query.view === "history") filters.push(inArray(trips.status, ["completed", "cancelled", "aborted"]));
      if (query.status) filters.push(eq(trips.status, query.status));
      if (query.vendorId) filters.push(eq(trips.vendorId, query.vendorId));
      if (query.vehicleId) filters.push(or(eq(trips.vehicleId, query.vehicleId), sql`exists (select 1 from ${tripSegments} s where s.trip_id = ${trips.id} and s.vehicle_id = ${query.vehicleId})`)!);
      if (query.driverId) filters.push(eq(trips.driverId, query.driverId));
      if (query.customerId) filters.push(eq(trips.customerId, query.customerId));
      if (query.from) filters.push(gte(sortKey, new Date(query.from)));
      if (query.to) filters.push(lt(sortKey, new Date(query.to)));
      if (query.search) filters.push(or(ilike(trips.code, likeTerm(query.search)), ilike(trips.lrNumber, likeTerm(query.search)))!);
      if (query.delayed === "true") filters.push(delayedSql());
      if (actor.scope === "self") filters.push(await this.selfFilter(tx, actor));
      if (query.cursor) {
        const [at, id] = query.cursor.split("|");
        filters.push(history ? sql`(${sortKey}, ${trips.id}) < (${at}::timestamptz, ${id}::uuid)` : sql`(${sortKey}, ${trips.id}) > (${at}::timestamptz, ${id}::uuid)`);
      }
      const rows = await tx
        .select({ t: trips, sortAt: sql<string>`to_char(${sortKey} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` })
        .from(trips)
        .where(and(...filters))
        .orderBy(history ? desc(sortKey) : asc(sortKey), history ? desc(trips.id) : asc(trips.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: await this.enrich(
          tx,
          page.map((r) => r.t),
        ),
        nextCursor: rows.length > query.limit && last ? `${last.sortAt}|${last.t.id}` : null,
      };
    });
  }

  stats(actor: AuthContext): Promise<TripStats> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const scope = actor.scope === "self" ? await this.selfFilter(tx, actor) : sql`true`;
      const byStatus = await tx
        .select({ status: trips.status, n: sql<number>`count(*)::int` })
        .from(trips)
        .where(and(isNull(trips.deletedAt), scope, sql`${trips.status} not in ('completed','cancelled','aborted')`))
        .groupBy(trips.status);
      const [delayed] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(trips)
        .where(and(isNull(trips.deletedAt), scope, delayedSql()));
      const dayStart = sql`(${settings.today}::date)::timestamp at time zone ${settings.timezone}`;
      const dayEnd = sql`(${addDays(settings.today, 1)}::date)::timestamp at time zone ${settings.timezone}`;
      const [done] = await tx
        .select({
          n: sql<number>`count(*)::int`,
          income: sql<string>`coalesce(sum(${trips.incomeAmount}), 0)::numeric(14,2)::text`,
          km: sql<string>`coalesce(sum(${trips.actualDistanceKm}), 0)::numeric(10,1)::text`,
        })
        .from(trips)
        .where(and(isNull(trips.deletedAt), scope, eq(trips.status, "completed"), gte(trips.completedAt, dayStart), lt(trips.completedAt, dayEnd)));
      const n = (s: string) => byStatus.find((r) => r.status === s)?.n ?? 0;
      return {
        draft: n("draft"),
        scheduled: n("scheduled"),
        assigned: n("assigned"),
        dispatched: n("dispatched"),
        running: n("running"),
        arrived: n("arrived"),
        onHold: n("on_hold"),
        delayed: delayed?.n ?? 0,
        completedToday: done?.n ?? 0,
        incomeToday: done?.income ?? "0.00",
        distanceTodayKm: done?.km ?? "0.0",
      };
    });
  }

  get(actor: AuthContext, id: string): Promise<TripDetail> {
    return this.db.tx(async (tx) => found((await this.loadMany(tx, actor, [id]))[0], "Trip"));
  }

  /** Full details of the given trips the caller can see (missing ids are omitted). */
  async loadMany(tx: Transaction, actor: AuthContext, ids: string[], options: { eventLimit?: number; closedWithinDays?: number } = {}): Promise<TripDetail[]> {
    if (!ids.length) return [];
    const filters: SQL[] = [inArray(trips.id, ids), isNull(trips.deletedAt)];
    // Devices keep open trips and recent history; older trips stay available online.
    if (options.closedWithinDays !== undefined) {
      filters.push(
        sql`(${trips.status} not in ('completed','cancelled','aborted') or coalesce(${trips.completedAt}, ${trips.cancelledAt}, ${trips.updatedAt}) > now() - make_interval(days => ${options.closedWithinDays}))`,
      );
    }
    if (actor.scope === "self") filters.push(await this.selfFilter(tx, actor));
    const rows = await tx.select().from(trips).where(and(...filters));
    if (!rows.length) return [];
    const visible = rows.map((r) => r.id);
    const items = await this.enrich(tx, rows);
    const [stopRows, segRows, eventRows, branchRows, states] = await inOrder([
      tx.select().from(tripStops).where(inArray(tripStops.tripId, visible)).orderBy(asc(tripStops.seq)),
      tx
        .select({ s: tripSegments, reg: vehicles.registrationNumber, driverName: drivers.name })
        .from(tripSegments)
        .innerJoin(vehicles, eq(vehicles.id, tripSegments.vehicleId))
        .leftJoin(drivers, eq(drivers.id, tripSegments.driverId))
        .where(inArray(tripSegments.tripId, visible))
        .orderBy(asc(tripSegments.startsAt)),
      tx.select().from(tripEvents).where(inArray(tripEvents.tripId, visible)).orderBy(asc(tripEvents.at), asc(tripEvents.recordedAt)),
      tx
        .select({ id: branches.id, name: branches.name })
        .from(branches)
        .where(inArray(branches.id, rows.map((r) => r.branchId).filter((b): b is string => !!b).concat(["00000000-0000-0000-0000-000000000000"]))),
      tx
        .select()
        .from(vehicleStates)
        .where(inArray(vehicleStates.vehicleId, rows.map((r) => r.vehicleId).filter((v): v is string => !!v).concat(["00000000-0000-0000-0000-000000000000"]))),
    ]);
    return rows.map((t, i) => {
      const state = t.vehicleId && !CLOSED_TRIP_STATUSES.includes(t.status as TripStatus) ? states.find((s) => s.vehicleId === t.vehicleId) : undefined;
      let events = eventRows.filter((e) => e.tripId === t.id);
      if (options.eventLimit && events.length > options.eventLimit) events = events.slice(-options.eventLimit);
      return {
        ...items[i]!,
        branch: branchRows.find((b) => b.id === t.branchId) ?? null,
        ewayBillNumber: t.ewayBillNumber,
        cargoWeightTonnes: t.cargoWeightTonnes,
        packages: t.packages,
        rateType: t.rateType as TripDetail["rateType"],
        rateAmount: t.rateAmount,
        distanceSource: t.distanceSource as TripDetail["distanceSource"],
        startOdometerKm: t.startOdometerKm,
        endOdometerKm: t.endOdometerKm,
        closeReason: t.closeReason,
        notes: t.notes,
        stops: stopRows.filter((s) => s.tripId === t.id).map(stopItem),
        segments: segRows
          .filter((s) => s.s.tripId === t.id)
          .map(({ s, reg, driverName }) => ({
            id: s.id,
            vehicle: { id: s.vehicleId, registrationNumber: reg },
            driver: s.driverId && driverName ? { id: s.driverId, name: driverName } : null,
            startsAt: s.startsAt.toISOString(),
            endsAt: s.endsAt?.toISOString() ?? null,
            startOdometerKm: s.startOdometerKm,
            endOdometerKm: s.endOdometerKm,
            gpsDistanceKm: s.gpsDistanceKm,
            endReason: s.endReason,
          })),
        events: events.map((e) => ({
          id: e.id,
          type: e.type,
          at: e.at.toISOString(),
          source: e.source as "user" | "gps" | "system",
          actorName: e.actorName,
          payload: e.payload as Record<string, unknown>,
        })),
        live: state
          ? {
              latitude: state.latitude,
              longitude: state.longitude,
              speedKph: state.speedKph,
              heading: state.heading,
              lastAt: state.lastAt.toISOString(),
              connectivity: state.connectivity as "online" | "stale" | "offline",
            }
          : null,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      };
    });
  }

  /** GPS track of the trip: every vehicle segment, thinned to `maxPoints`. */
  track(actor: AuthContext, id: string, maxPoints = 2000): Promise<TrackResponse> {
    return this.db.tx(async (tx) => {
      const [trip] = await this.loadMany(tx, actor, [id], { eventLimit: 1 });
      if (!trip) throw Errors.notFound("Trip");
      const points: { ts: Date; latitude: number; longitude: number; speedKph: number | null; ignition: boolean | null }[] = [];
      for (const s of trip.segments) {
        const rows = await tx
          .select({ ts: telemetryPoints.ts, latitude: telemetryPoints.latitude, longitude: telemetryPoints.longitude, speedKph: telemetryPoints.speedKph, ignition: telemetryPoints.ignition })
          .from(telemetryPoints)
          .where(
            and(
              eq(telemetryPoints.vehicleId, s.vehicle.id),
              eq(telemetryPoints.quality, "ok"),
              gte(telemetryPoints.ts, new Date(s.startsAt)),
              s.endsAt ? lt(telemetryPoints.ts, new Date(s.endsAt)) : sql`true`,
            ),
          )
          .orderBy(asc(telemetryPoints.ts));
        points.push(...rows);
      }
      const distanceKm = Math.round(drivenDistanceKm(points.map((p) => ({ ...p, timestamp: p.ts }))) * 10) / 10;
      const step = Math.ceil(points.length / maxPoints);
      const kept = step > 1 ? points.filter((_, i) => i % step === 0 || i === points.length - 1) : points;
      return {
        points: kept.map((p) => ({ ts: p.ts.toISOString(), latitude: p.latitude, longitude: p.longitude, speedKph: p.speedKph, ignition: p.ignition })),
        distanceKm,
        sampled: step > 1,
      };
    });
  }

  // ── planning ──

  async create(actor: AuthContext, input: TripInput): Promise<TripDetail> {
    const id = input.id ?? uuidv7();
    await this.db.tx(async (tx) => {
      await assertVendorUsable(tx, input.vendorId);
      if (input.branchId) await assertBranchUsable(tx, input.branchId);
      if (input.customerId) await assertCustomer(tx, input.customerId);
      const stops = await resolveStops(tx, input.stops);
      const settings = await tenantSettings(tx);
      const year = new Date().getUTCFullYear();
      const [{ n }] = (await tx.execute<{ n: string }>(sql`select next_tenant_counter(${`trip:${year}`}) as n`)).rows as [{ n: string }];
      const code = `TRP-${year}-${String(n).padStart(6, "0")}`;
      const estimated = input.estimatedDistanceKm ?? estimateDistance(stops);
      const status: TripStatus = input.draft || !input.plannedDepartureAt ? "draft" : "scheduled";
      try {
        await tx.insert(trips).values({
          id,
          tenantId: actor.tenantId!,
          vendorId: input.vendorId,
          branchId: input.branchId ?? null,
          code,
          lrNumber: input.lrNumber ?? null,
          ewayBillNumber: input.ewayBillNumber ?? null,
          customerId: input.customerId ?? null,
          status,
          plannedDepartureAt: input.plannedDepartureAt ? new Date(input.plannedDepartureAt) : null,
          expectedArrivalAt: input.expectedArrivalAt ? new Date(input.expectedArrivalAt) : null,
          cargoDescription: input.cargoDescription ?? null,
          cargoWeightTonnes: input.cargoWeightTonnes ?? null,
          packages: input.packages ?? null,
          estimatedDistanceKm: estimated,
          rateType: input.rateType ?? null,
          rateAmount: input.rateAmount ?? null,
          incomeAmount: tripIncome((input.rateType ?? null) as RateType | null, input.rateAmount ?? null, estimated, input.cargoWeightTonnes ?? null),
          currency: settings.currency,
          notes: input.notes ?? null,
          createdBy: actor.system ? null : actor.userId,
          updatedBy: actor.system ? null : actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`LR number ${input.lrNumber} is already used on another trip.`);
        throw err;
      }
      await insertStops(tx, actor.tenantId!, input.vendorId, id, stops);
      const trip = await lockTrip(tx, id);
      await this.timeline(tx, trip, "created", new Date(), { code, status });
      await this.audit.record(tx, { action: "trip.created", entityType: "trip", entityId: id, after: { code, vendorId: input.vendorId, status } });
      await this.events.emit(tx, { type: "trip.created", aggregateType: "trip", aggregateId: id, vendorId: input.vendorId, payload: { tripId: id, code, status } });
      if (input.vehicleId) await this.assignTx(tx, actor, trip, { vehicleId: input.vehicleId, driverId: input.driverId ?? null });
    });
    return this.get(actor, id);
  }

  async update(actor: AuthContext, id: string, input: TripUpdate): Promise<TripDetail> {
    await this.db.tx(async (tx) => {
      const trip = await this.lockVisible(tx, actor, id);
      assertVersion(trip, input.version);
      const status = trip.status as TripStatus;
      if (CLOSED_TRIP_STATUSES.includes(status)) throw Errors.conflict("A closed trip cannot be changed.");
      const planning = ["draft", "scheduled", "assigned"].includes(status) || (status === "on_hold" && ["scheduled", "assigned"].includes(trip.heldFromStatus ?? ""));
      if (!planning) {
        const locked = Object.keys(definedOnly(input)).filter((k) => !LATE_EDITABLE.has(k));
        if (locked.length) throw Errors.conflict("The route, vendor and departure cannot change once the trip is dispatched.");
      }
      if (input.vendorId && input.vendorId !== trip.vendorId) {
        if (trip.vehicleId) throw Errors.conflict("Unassign the vehicle before moving the trip to another vendor.");
        await assertVendorUsable(tx, input.vendorId);
      }
      if (input.branchId) await assertBranchUsable(tx, input.branchId);
      if (input.customerId) await assertCustomer(tx, input.customerId);
      const vendorId = input.vendorId ?? trip.vendorId;
      let estimated = input.estimatedDistanceKm !== undefined ? input.estimatedDistanceKm : trip.estimatedDistanceKm;
      if (input.stops) {
        const stops = await resolveStops(tx, input.stops);
        await tx.delete(tripStops).where(eq(tripStops.tripId, id));
        await insertStops(tx, trip.tenantId, vendorId, id, stops);
        if (input.estimatedDistanceKm === undefined) estimated = estimateDistance(stops) ?? trip.estimatedDistanceKm;
      }
      const { stops: _stops, version: _version, plannedDepartureAt, expectedArrivalAt, ...fields } = input;
      const patch: Partial<TripRow> = {
        ...(definedOnly(fields) as Partial<TripRow>),
        ...(plannedDepartureAt !== undefined ? { plannedDepartureAt: plannedDepartureAt ? new Date(plannedDepartureAt) : null } : {}),
        ...(expectedArrivalAt !== undefined ? { expectedArrivalAt: expectedArrivalAt ? new Date(expectedArrivalAt) : null } : {}),
        estimatedDistanceKm: estimated,
      };
      const rateType = (input.rateType !== undefined ? input.rateType : trip.rateType) as RateType | null;
      const rateAmount = input.rateAmount !== undefined ? input.rateAmount : trip.rateAmount;
      const weight = input.cargoWeightTonnes !== undefined ? input.cargoWeightTonnes : trip.cargoWeightTonnes;
      patch.incomeAmount = tripIncome(rateType, rateAmount, trip.actualDistanceKm ?? estimated, weight);
      try {
        await tx
          .update(trips)
          .set({ ...patch, updatedBy: actor.system ? null : actor.userId, version: bumpVersion(trips.version) })
          .where(eq(trips.id, id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`LR number ${input.lrNumber} is already used on another trip.`);
        throw err;
      }
      const changed = Object.keys(definedOnly(input)).filter((k) => k !== "version");
      await this.timeline(tx, trip, "updated", new Date(), { fields: changed });
      await this.audit.record(tx, { action: "trip.updated", entityType: "trip", entityId: id, after: { fields: changed } });
    });
    return this.get(actor, id);
  }

  // ── assignment ──

  async assign(actor: AuthContext, id: string, input: AssignTripRequest): Promise<TripDetail> {
    await this.db.tx(async (tx) => {
      const trip = await this.lockVisible(tx, actor, id);
      assertVersion(trip, input.version);
      await this.assignTx(tx, actor, trip, { vehicleId: input.vehicleId, driverId: input.driverId ?? null });
    });
    return this.get(actor, id);
  }

  private async assignTx(tx: Transaction, actor: AuthContext, trip: TripRow, input: { vehicleId: string; driverId: string | null }): Promise<void> {
    const status = nextOrFail(trip.status as TripStatus, "assign");
    if (!trip.plannedDepartureAt) throw Errors.validation([{ path: "plannedDepartureAt", message: "Plan the departure before assigning a vehicle" }]);
    const vehicle = await usableVehicle(tx, input.vehicleId, trip.vendorId);
    const driver = await usableDriver(tx, input.driverId ?? (await currentDriverOf(tx, vehicle.id)), trip.vendorId, trip.plannedDepartureAt);
    await tx
      .update(trips)
      .set({ status, vehicleId: vehicle.id, driverId: driver.id, updatedBy: actor.system ? null : actor.userId, version: bumpVersion(trips.version) })
      .where(eq(trips.id, trip.id));
    const payload = { tripId: trip.id, vehicleId: vehicle.id, registrationNumber: vehicle.registrationNumber, driverId: driver.id, driverName: driver.name };
    await this.timeline(tx, trip, "assign", new Date(), payload);
    await this.audit.record(tx, { action: "trip.assigned", entityType: "trip", entityId: trip.id, before: { vehicleId: trip.vehicleId, driverId: trip.driverId }, after: payload });
    await this.events.emit(tx, { type: "trip.assigned", aggregateType: "trip", aggregateId: trip.id, vendorId: trip.vendorId, payload });
  }

  // ── lifecycle ──

  async act(actor: AuthContext, id: string, action: TripActionName, input: { at?: string; reason?: string | null; odometerKm?: string | null; version: number }): Promise<TripDetail> {
    if (!actor.permissions.has(ACTION_PERMISSION[action])) throw Errors.forbidden();
    await this.db.tx(async (tx) => {
      const trip = await this.lockVisible(tx, actor, id);
      assertVersion(trip, input.version);
      await this.actTx(tx, trip, action, { at: input.at ? new Date(input.at) : undefined, reason: input.reason ?? null, odometerKm: input.odometerKm ?? null, source: "user" });
    });
    return this.get(actor, id);
  }

  /** Apply a lifecycle action inside a transaction (also used by the GPS engine). */
  async actTx(tx: Transaction, trip: TripRow, action: TripAction, opts: ActionOptions = {}): Promise<TripRow> {
    const from = trip.status as TripStatus;
    const to = nextOrFail(from, action, (trip.heldFromStatus as TripStatus | null) ?? null);
    const at = when(opts.at);
    if (NEEDS_REASON.includes(action) && !opts.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
    const patch: Partial<TripRow> = { status: to };
    const userId = currentUserId();

    switch (action) {
      case "schedule":
        if (!trip.plannedDepartureAt) throw Errors.validation([{ path: "plannedDepartureAt", message: "Plan the departure first" }]);
        break;
      case "unassign":
        Object.assign(patch, { vehicleId: null, driverId: null });
        break;
      case "dispatch":
        await this.claimVehicle(tx, trip);
        patch.dispatchedAt = at;
        break;
      case "start": {
        if (!trip.vehicleId) throw Errors.conflict("Assign a vehicle before starting the trip.");
        if (from === "assigned") {
          await this.claimVehicle(tx, trip);
          patch.dispatchedAt = at;
        }
        const reading = await vehicleReading(tx, trip.vehicleId);
        const odometer = opts.odometerKm ?? reading.odometerKm;
        await tx.insert(tripSegments).values({
          id: uuidv7(),
          tenantId: trip.tenantId,
          vendorId: trip.vendorId,
          tripId: trip.id,
          vehicleId: trip.vehicleId,
          driverId: trip.driverId,
          startsAt: at,
          startOdometerKm: odometer,
          startFuelPct: reading.fuelPct,
          createdBy: userId,
        });
        await setOperational(tx, trip.vehicleId, "on_trip");
        Object.assign(patch, { startedAt: at, startOdometerKm: odometer });
        // Leaving now: the pickup is done.
        await tx
          .update(tripStops)
          .set({ arrivedAt: sql`coalesce(${tripStops.arrivedAt}, ${at})`, departedAt: sql`coalesce(${tripStops.departedAt}, ${at})`, arrivalSource: sql`coalesce(${tripStops.arrivalSource}, 'manual')` })
          .where(and(eq(tripStops.tripId, trip.id), eq(tripStops.kind, "pickup")));
        break;
      }
      case "arrive":
        if (trip.startedAt && at < trip.startedAt) throw Errors.validation([{ path: "at", message: "Arrival cannot be before the start" }]);
        patch.arrivedAt = at;
        await tx
          .update(tripStops)
          .set({ arrivedAt: sql`coalesce(${tripStops.arrivedAt}, ${at})`, arrivalSource: sql`coalesce(${tripStops.arrivalSource}, ${opts.source === "gps" ? "gps" : "manual"})` })
          .where(and(eq(tripStops.tripId, trip.id), eq(tripStops.kind, "drop")));
        break;
      case "complete":
      case "abort": {
        const closed = await this.closeSegments(tx, trip, at, action === "complete" ? "Trip completed" : `Trip aborted: ${opts.reason}`, opts.odometerKm ?? null);
        Object.assign(patch, closed);
        if (action === "complete") {
          patch.completedAt = at;
          await tx.update(tripStops).set({ departedAt: sql`coalesce(${tripStops.departedAt}, ${at})` }).where(and(eq(tripStops.tripId, trip.id), eq(tripStops.kind, "drop")));
        } else {
          Object.assign(patch, { cancelledAt: at, closeReason: opts.reason });
        }
        patch.incomeAmount = tripIncome(trip.rateType as RateType | null, trip.rateAmount, closed.actualDistanceKm ?? trip.estimatedDistanceKm, trip.cargoWeightTonnes);
        if (trip.vehicleId) await releaseVehicle(tx, trip.vehicleId);
        break;
      }
      case "cancel":
        Object.assign(patch, { cancelledAt: at, closeReason: opts.reason });
        break;
      case "hold":
        Object.assign(patch, { heldFromStatus: from, closeReason: opts.reason });
        break;
      case "resume":
        Object.assign(patch, { heldFromStatus: null, closeReason: null });
        break;
      case "assign":
        throw new Error("Use assignTx for assignment");
    }

    await tx
      .update(trips)
      .set({ ...patch, updatedBy: userId, version: bumpVersion(trips.version) })
      .where(eq(trips.id, trip.id));
    const payload = { tripId: trip.id, code: trip.code, from, to, ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.details ?? {}) };
    await this.timeline(tx, trip, action, at, payload, opts.source);
    // Freight income is earned when the trip is completed (accrual); invoices bill it later.
    if (action === "complete" && patch.incomeAmount && Number(patch.incomeAmount) > 0) {
      await postAutomatic(tx, {
        tenantId: trip.tenantId,
        vendorId: trip.vendorId,
        kind: "income",
        categoryCode: "freight",
        source: "trip",
        sourceId: trip.id,
        at,
        amount: patch.incomeAmount,
        total: patch.incomeAmount,
        vehicleId: trip.vehicleId,
        tripId: trip.id,
        driverId: trip.driverId,
        customerId: trip.customerId,
        reference: trip.lrNumber ?? trip.code,
        description: `Freight ${trip.code}`,
      });
    }
    await this.audit.record(tx, { action: EVENT_NAMES[action], entityType: "trip", entityId: trip.id, before: { status: from }, after: payload });
    await this.events.emit(tx, { type: EVENT_NAMES[action], aggregateType: "trip", aggregateId: trip.id, vendorId: trip.vendorId, payload: { ...payload, at: at.toISOString() } });
    return lockTrip(tx, trip.id);
  }

  /** Replace the vehicle of a dispatched or running trip, keeping the history (specification 07). */
  async swapVehicle(actor: AuthContext, id: string, input: SwapVehicleRequest): Promise<TripDetail> {
    await this.db.tx(async (tx) => {
      const trip = await this.lockVisible(tx, actor, id);
      assertVersion(trip, input.version);
      if (!canSwapVehicle(trip.status as TripStatus, trip.heldFromStatus as TripStatus | null)) {
        throw Errors.conflict("The vehicle can be swapped only on a dispatched or running trip.");
      }
      if (input.vehicleId === trip.vehicleId) throw Errors.validation([{ path: "vehicleId", message: "Choose a different vehicle" }]);
      const at = when(input.at ? new Date(input.at) : undefined);
      const vehicle = await usableVehicle(tx, input.vehicleId, trip.vendorId);
      const driver = input.driverId ? await usableDriver(tx, input.driverId, trip.vendorId, at) : null;
      const driverId = driver?.id ?? trip.driverId;
      await assertVehicleFree(tx, vehicle.id, trip.id, vehicle.registrationNumber);
      if (driverId && driverId !== trip.driverId) await assertDriverFree(tx, driverId, trip.id);

      const oldVehicleId = trip.vehicleId!;
      const before = await vehicleReading(tx, oldVehicleId);
      const running = (trip.status === "on_hold" ? trip.heldFromStatus : trip.status) === "running";
      let closedKm: string | null = null;
      if (running) {
        const open = (await tx.select().from(tripSegments).where(and(eq(tripSegments.tripId, trip.id), isNull(tripSegments.endsAt))))[0];
        if (open) {
          const km = await gpsDistance(tx, open.vehicleId, open.startsAt, at);
          closedKm = km;
          await tx
            .update(tripSegments)
            .set({ endsAt: at, endOdometerKm: input.odometerKm ?? before.odometerKm, endFuelPct: before.fuelPct, gpsDistanceKm: km, endReason: input.reason, endedBy: currentUserId() })
            .where(eq(tripSegments.id, open.id));
        }
        const after = await vehicleReading(tx, vehicle.id);
        await tx.insert(tripSegments).values({
          id: uuidv7(),
          tenantId: trip.tenantId,
          vendorId: trip.vendorId,
          tripId: trip.id,
          vehicleId: vehicle.id,
          driverId,
          startsAt: at,
          startOdometerKm: after.odometerKm,
          startFuelPct: after.fuelPct,
          createdBy: currentUserId(),
        });
        await setOperational(tx, vehicle.id, "on_trip");
      }
      await tx
        .update(vehicles)
        .set({ operationalStatus: input.sendToMaintenance ? "maintenance" : await idleStatusOf(tx, oldVehicleId), version: bumpVersion(vehicles.version) })
        .where(and(eq(vehicles.id, oldVehicleId), ne(vehicles.operationalStatus, "maintenance")));
      try {
        await tx
          .update(trips)
          .set({ vehicleId: vehicle.id, driverId, updatedBy: currentUserId(), version: bumpVersion(trips.version) })
          .where(eq(trips.id, trip.id));
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`${vehicle.registrationNumber} is already on another trip.`);
        throw err;
      }
      const payload = {
        tripId: trip.id,
        code: trip.code,
        fromVehicleId: oldVehicleId,
        toVehicleId: vehicle.id,
        toRegistrationNumber: vehicle.registrationNumber,
        driverId,
        reason: input.reason,
        odometerKm: input.odometerKm ?? before.odometerKm,
        fuelPct: before.fuelPct,
        segmentDistanceKm: closedKm,
        sentToMaintenance: input.sendToMaintenance,
      };
      await this.timeline(tx, trip, "vehicle_swapped", at, payload);
      await this.audit.record(tx, { action: "trip.vehicle_swapped", entityType: "trip", entityId: trip.id, before: { vehicleId: oldVehicleId }, after: payload });
      await this.events.emit(tx, { type: "trip.vehicle_swapped", aggregateType: "trip", aggregateId: trip.id, vendorId: trip.vendorId, payload });
    });
    return this.get(actor, id);
  }

  /** Record arrival at / departure from a stop (manually; the GPS engine does this automatically). */
  async stopAction(actor: AuthContext, id: string, stopId: string, input: StopActionRequest): Promise<TripDetail> {
    if (!actor.permissions.has("trip.complete") && !actor.permissions.has("trip.start")) throw Errors.forbidden();
    await this.db.tx(async (tx) => {
      const trip = await this.lockVisible(tx, actor, id);
      await this.stopActionTx(tx, trip, stopId, input.action, when(input.at ? new Date(input.at) : undefined), "user");
    });
    return this.get(actor, id);
  }

  async stopActionTx(tx: Transaction, trip: TripRow, stopId: string, action: "arrive" | "depart", at: Date, source: "user" | "gps", details: Record<string, unknown> = {}): Promise<void> {
    if (trip.status !== "running") throw Errors.conflict("Stops are recorded while the trip is running.");
    const stop = found((await tx.select().from(tripStops).where(and(eq(tripStops.id, stopId), eq(tripStops.tripId, trip.id))))[0], "Stop");
    if (action === "arrive") {
      if (stop.arrivedAt) return;
      await tx.update(tripStops).set({ arrivedAt: at, arrivalSource: source === "gps" ? "gps" : "manual" }).where(eq(tripStops.id, stop.id));
    } else {
      if (stop.departedAt) return;
      await tx
        .update(tripStops)
        .set({ departedAt: at, arrivedAt: sql`coalesce(${tripStops.arrivedAt}, ${at})`, arrivalSource: sql`coalesce(${tripStops.arrivalSource}, ${source === "gps" ? "gps" : "manual"})` })
        .where(eq(tripStops.id, stop.id));
    }
    await this.timeline(tx, trip, action === "arrive" ? "stop_arrived" : "stop_departed", at, { stopId: stop.id, stop: stop.name, kind: stop.kind, ...details }, source);
  }

  // ── internals ──

  private async timeline(tx: Transaction, trip: TripRow, type: string, at: Date, payload: Record<string, unknown>, source: "user" | "gps" | "system" = "user"): Promise<void> {
    const auth = requestContext.get()?.auth;
    const system = !auth || auth.system;
    await tx.insert(tripEvents).values({
      id: uuidv7(),
      tenantId: trip.tenantId,
      vendorId: trip.vendorId,
      tripId: trip.id,
      type,
      at,
      source: system ? (source === "user" ? "system" : source) : source,
      actorId: system ? null : auth.userId,
      actorName: auth?.userName ?? null,
      payload,
    });
  }

  /** The vehicle and driver must not be on another trip that is under way. */
  private async claimVehicle(tx: Transaction, trip: TripRow): Promise<void> {
    if (!trip.vehicleId || !trip.driverId) throw Errors.conflict("Assign a vehicle and a driver first.");
    const vehicle = await usableVehicle(tx, trip.vehicleId, trip.vendorId);
    await assertVehicleFree(tx, vehicle.id, trip.id, vehicle.registrationNumber);
    await assertDriverFree(tx, trip.driverId, trip.id);
  }

  /** End the open segment; actual distance from GPS when every segment has it, otherwise the odometer. */
  private async closeSegments(tx: Transaction, trip: TripRow, at: Date, reason: string, odometerKm: string | null): Promise<Partial<TripRow>> {
    const open = (await tx.select().from(tripSegments).where(and(eq(tripSegments.tripId, trip.id), isNull(tripSegments.endsAt))))[0];
    if (open) {
      const reading = await vehicleReading(tx, open.vehicleId);
      await tx
        .update(tripSegments)
        .set({
          endsAt: at,
          endOdometerKm: odometerKm ?? reading.odometerKm,
          endFuelPct: reading.fuelPct,
          gpsDistanceKm: await gpsDistance(tx, open.vehicleId, open.startsAt, at),
          endReason: reason,
          endedBy: currentUserId(),
        })
        .where(eq(tripSegments.id, open.id));
    }
    const segments = await tx.select().from(tripSegments).where(eq(tripSegments.tripId, trip.id)).orderBy(asc(tripSegments.startsAt));
    if (!segments.length) return {};
    const gps = segments.every((s) => s.gpsDistanceKm !== null && Number(s.gpsDistanceKm) > 0);
    const odometer = segments.every((s) => s.startOdometerKm !== null && s.endOdometerKm !== null && Number(s.endOdometerKm) >= Number(s.startOdometerKm));
    const sum = (f: (s: (typeof segments)[number]) => number) => (Math.round(segments.reduce((t, s) => t + f(s), 0) * 10) / 10).toFixed(1);
    const last = segments[segments.length - 1]!;
    return {
      endOdometerKm: last.endOdometerKm,
      ...(gps
        ? { actualDistanceKm: sum((s) => Number(s.gpsDistanceKm)), distanceSource: "gps" }
        : odometer
          ? { actualDistanceKm: sum((s) => Number(s.endOdometerKm) - Number(s.startOdometerKm)), distanceSource: "odometer" }
          : {}),
    };
  }

  private async lockVisible(tx: Transaction, actor: AuthContext, id: string): Promise<TripRow> {
    const filters: SQL[] = [eq(trips.id, id), isNull(trips.deletedAt)];
    if (actor.scope === "self") filters.push(await this.selfFilter(tx, actor));
    return found((await tx.select().from(trips).where(and(...filters)).for("update"))[0], "Trip");
  }

  /** Drivers see the trips they drive (or drove part of). */
  private async selfFilter(tx: Transaction, actor: AuthContext): Promise<SQL> {
    const me = (await tx.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, actor.userId)))[0];
    if (!me) return sql`false`;
    return or(eq(trips.driverId, me.id), sql`exists (select 1 from ${tripSegments} s where s.trip_id = ${trips.id} and s.driver_id = ${me.id})`)!;
  }

  /** List items for trips (names, route ends, live progress), in 5 queries. */
  private async enrich(tx: Transaction, rows: TripRow[]): Promise<TripListItem[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const none = "00000000-0000-0000-0000-000000000000";
    const pick = (f: (r: TripRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x)), none];
    const [vendorRows, customerRows, vehicleRows, driverRows, stopRows, segCounts, states, alertCounts] = await inOrder([
      tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, pick((r) => r.vendorId))),
      tx.select({ id: customers.id, name: customers.name }).from(customers).where(inArray(customers.id, pick((r) => r.customerId))),
      tx.select({ id: vehicles.id, reg: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, pick((r) => r.vehicleId))),
      tx.select({ id: drivers.id, name: drivers.name, phone: drivers.phone }).from(drivers).where(inArray(drivers.id, pick((r) => r.driverId))),
      tx
        .select({ tripId: tripStops.tripId, seq: tripStops.seq, kind: tripStops.kind, name: tripStops.name, latitude: tripStops.latitude, longitude: tripStops.longitude, city: sql<string | null>`${customerSites.address} ->> 'city'` })
        .from(tripStops)
        .leftJoin(customerSites, eq(customerSites.id, tripStops.customerSiteId))
        .where(inArray(tripStops.tripId, ids))
        .orderBy(asc(tripStops.seq)),
      tx
        .select({ tripId: tripSegments.tripId, n: sql<number>`count(*)::int` })
        .from(tripSegments)
        .where(inArray(tripSegments.tripId, ids))
        .groupBy(tripSegments.tripId),
      tx
        .select({ vehicleId: vehicleStates.vehicleId, latitude: vehicleStates.latitude, longitude: vehicleStates.longitude })
        .from(vehicleStates)
        .where(inArray(vehicleStates.vehicleId, pick((r) => (r.status === "running" ? r.vehicleId : null)))),
      tx
        .select({ tripId: alerts.tripId, n: sql<number>`count(*)::int` })
        .from(alerts)
        .where(and(inArray(alerts.tripId, ids), ne(alerts.status, "resolved")))
        .groupBy(alerts.tripId),
    ]);
    const now = new Date();
    return rows.map((t) => {
      const stops = stopRows.filter((s) => s.tripId === t.id);
      const origin = stops[0];
      const destination = stops[stops.length - 1];
      const vehicle = vehicleRows.find((v) => v.id === t.vehicleId);
      const driver = driverRows.find((d) => d.id === t.driverId);
      const customer = customerRows.find((c) => c.id === t.customerId);
      const state = t.status === "running" ? states.find((s) => s.vehicleId === t.vehicleId) : undefined;
      const progress = tripProgress(
        {
          status: t.status as TripStatus,
          plannedDepartureAt: t.plannedDepartureAt,
          expectedArrivalAt: t.expectedArrivalAt,
          startedAt: t.startedAt,
          arrivedAt: t.arrivedAt,
          origin,
          destination,
          position: state ?? null,
        },
        now,
      );
      const place = (s: typeof origin) => ({ name: s?.name ?? "—", short: s ? shortPlaceName(s.name, s.city) : "—", latitude: s?.latitude ?? null, longitude: s?.longitude ?? null });
      return {
        id: t.id,
        code: t.code,
        lrNumber: t.lrNumber,
        status: t.status as TripListItem["status"],
        heldFromStatus: t.heldFromStatus as TripListItem["heldFromStatus"],
        vendor: { id: t.vendorId, name: vendorRows.find((v) => v.id === t.vendorId)?.name ?? "—" },
        customer: customer ? { id: customer.id, name: customer.name } : null,
        vehicle: vehicle ? { id: vehicle.id, registrationNumber: vehicle.reg } : null,
        driver: driver ? { id: driver.id, name: driver.name, phone: driver.phone ?? null } : null,
        origin: place(origin),
        destination: place(destination),
        stopCount: stops.length,
        plannedDepartureAt: t.plannedDepartureAt?.toISOString() ?? null,
        expectedArrivalAt: t.expectedArrivalAt?.toISOString() ?? null,
        startedAt: t.startedAt?.toISOString() ?? null,
        arrivedAt: t.arrivedAt?.toISOString() ?? null,
        completedAt: t.completedAt?.toISOString() ?? null,
        progressPct: progress.progressPct,
        etaAt: progress.etaAt?.toISOString() ?? null,
        remainingKm: progress.remainingKm,
        delayMinutes: progress.delayMinutes,
        estimatedDistanceKm: t.estimatedDistanceKm,
        actualDistanceKm: t.actualDistanceKm,
        cargoDescription: t.cargoDescription,
        incomeAmount: t.incomeAmount,
        currency: t.currency,
        swapped: (segCounts.find((s) => s.tripId === t.id)?.n ?? 0) > 1,
        openAlerts: alertCounts.find((a) => a.tripId === t.id)?.n ?? 0,
        version: t.version,
      };
    });
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

/** SQL approximation of "delayed" (late departure, or past the expected arrival while running). */
function delayedSql(): SQL {
  return sql`(
    (${trips.status} in ('scheduled','assigned','dispatched') and ${trips.plannedDepartureAt} < now() - interval '30 minutes')
    or (${trips.status} = 'running' and ${trips.expectedArrivalAt} < now())
  )`;
}

function nextOrFail(from: TripStatus, action: TripAction, heldFrom: TripStatus | null = null): TripStatus {
  try {
    return nextTripStatus(from, action, heldFrom);
  } catch (err) {
    if (err instanceof TripTransitionError) throw Errors.conflict(err.message);
    throw err;
  }
}

/** When an action happened: now by default; a device clock ahead of the server is capped at now. */
function when(at: Date | undefined): Date {
  const now = new Date();
  if (!at || Number.isNaN(at.getTime()) || at > now) return now;
  return at;
}

function currentUserId(): string | null {
  const auth = requestContext.get()?.auth;
  return auth && !auth.system ? auth.userId : null;
}

export async function lockTrip(tx: Transaction, id: string): Promise<TripRow> {
  return found((await tx.select().from(trips).where(and(eq(trips.id, id), isNull(trips.deletedAt))).for("update"))[0], "Trip");
}

function stopItem(s: StopRow) {
  return {
    id: s.id,
    seq: s.seq,
    kind: s.kind as "pickup" | "waypoint" | "drop",
    name: s.name,
    address: s.address,
    latitude: s.latitude,
    longitude: s.longitude,
    customerSiteId: s.customerSiteId,
    geofenceId: s.geofenceId,
    radiusM: s.radiusM,
    plannedAt: s.plannedAt?.toISOString() ?? null,
    arrivedAt: s.arrivedAt?.toISOString() ?? null,
    departedAt: s.departedAt?.toISOString() ?? null,
    arrivalSource: s.arrivalSource as "manual" | "gps" | null,
  };
}

async function assertVendorUsable(tx: Transaction, vendorId: string): Promise<void> {
  const vendor = (await tx.select({ status: vendors.status }).from(vendors).where(and(eq(vendors.id, vendorId), isNull(vendors.deletedAt))))[0];
  if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
  if (vendor.status !== "active") throw Errors.validation([{ path: "vendorId", message: "The vendor is inactive" }]);
}

async function assertCustomer(tx: Transaction, customerId: string): Promise<void> {
  const c = (await tx.select({ status: customers.status }).from(customers).where(and(eq(customers.id, customerId), isNull(customers.deletedAt))))[0];
  if (!c) throw Errors.validation([{ path: "customerId", message: "Choose an existing customer" }]);
  if (c.status !== "active") throw Errors.validation([{ path: "customerId", message: "The customer is inactive" }]);
}

type ResolvedStop = TripStopInput & { latitude: number | null; longitude: number | null };

/** Fill stop names and coordinates from customer sites and geofences. */
async function resolveStops(tx: Transaction, stops: TripStopInput[]): Promise<ResolvedStop[]> {
  const siteIds = stops.map((s) => s.customerSiteId).filter((x): x is string => !!x);
  const fenceIds = stops.map((s) => s.geofenceId).filter((x): x is string => !!x);
  const sites = siteIds.length ? await tx.select().from(customerSites).where(and(inArray(customerSites.id, siteIds), isNull(customerSites.deletedAt))) : [];
  const fences = fenceIds.length
    ? await tx.select({ id: geofences.id, name: geofences.name, lat: geofences.centerLat, lng: geofences.centerLng }).from(geofences).where(and(inArray(geofences.id, fenceIds), isNull(geofences.deletedAt)))
    : [];
  return stops.map((s, i) => {
    const site = s.customerSiteId ? sites.find((x) => x.id === s.customerSiteId) : undefined;
    if (s.customerSiteId && !site) throw Errors.validation([{ path: `stops.${i}.customerSiteId`, message: "Choose an existing customer site" }]);
    const fence = s.geofenceId ? fences.find((x) => x.id === s.geofenceId) : undefined;
    if (s.geofenceId && !fence) throw Errors.validation([{ path: `stops.${i}.geofenceId`, message: "Choose an existing geofence" }]);
    const address = (site?.address as { line1?: string; city?: string } | undefined) ?? undefined;
    return {
      ...s,
      address: s.address ?? (address ? [address.line1, address.city].filter(Boolean).join(", ") || null : null),
      latitude: s.latitude ?? site?.latitude ?? fence?.lat ?? null,
      longitude: s.longitude ?? site?.longitude ?? fence?.lng ?? null,
    };
  });
}

async function insertStops(tx: Transaction, tenantId: string, vendorId: string, tripId: string, stops: ResolvedStop[]): Promise<void> {
  await tx.insert(tripStops).values(
    stops.map((s, seq) => ({
      id: uuidv7(),
      tenantId,
      vendorId,
      tripId,
      seq,
      kind: s.kind,
      name: s.name,
      address: s.address ?? null,
      latitude: s.latitude,
      longitude: s.longitude,
      customerSiteId: s.customerSiteId ?? null,
      geofenceId: s.geofenceId ?? null,
      radiusM: s.radiusM ?? 500,
      plannedAt: s.plannedAt ? new Date(s.plannedAt) : null,
    })),
  );
}

/** Road distance estimate from the stop coordinates (straight lines × road factor). */
function estimateDistance(stops: ResolvedStop[]): string | null {
  const points = stops.filter((s) => s.latitude !== null && s.longitude !== null).map((s) => ({ lat: s.latitude!, lng: s.longitude! }));
  if (points.length < 2 || points.length < stops.length) return null;
  return (Math.round(pathLengthKm(points) * ROAD_FACTOR * 10) / 10).toFixed(1);
}

async function usableVehicle(tx: Transaction, vehicleId: string, vendorId: string) {
  const v = (await tx.select().from(vehicles).where(and(eq(vehicles.id, vehicleId), isNull(vehicles.deletedAt))))[0];
  if (!v) throw Errors.validation([{ path: "vehicleId", message: "Choose a vehicle you have access to" }]);
  if (v.vendorId !== vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle must belong to the trip's vendor" }]);
  if (v.lifecycleStatus !== "active") throw Errors.validation([{ path: "vehicleId", message: `${v.registrationNumber} is not active` }]);
  if (v.operationalStatus === "maintenance") throw Errors.validation([{ path: "vehicleId", message: `${v.registrationNumber} is in maintenance` }]);
  return v;
}

async function currentDriverOf(tx: Transaction, vehicleId: string): Promise<string | null> {
  const a = (
    await tx
      .select({ driverId: vehicleDriverAssignments.driverId })
      .from(vehicleDriverAssignments)
      .where(and(eq(vehicleDriverAssignments.vehicleId, vehicleId), isNull(vehicleDriverAssignments.endsAt)))
  )[0];
  return a?.driverId ?? null;
}

async function usableDriver(tx: Transaction, driverId: string | null, vendorId: string, at: Date) {
  if (!driverId) throw Errors.validation([{ path: "driverId", message: "The vehicle has no driver: choose one" }]);
  const d = (await tx.select().from(drivers).where(and(eq(drivers.id, driverId), isNull(drivers.deletedAt))))[0];
  if (!d) throw Errors.validation([{ path: "driverId", message: "Choose a driver you have access to" }]);
  if (d.vendorId !== vendorId) throw Errors.validation([{ path: "driverId", message: "The driver must belong to the trip's vendor" }]);
  if (d.status !== "active") throw Errors.validation([{ path: "driverId", message: `${d.name} is not active` }]);
  if (d.licenseExpiry < at.toISOString().slice(0, 10)) throw Errors.validation([{ path: "driverId", message: `${d.name}'s licence expires before the trip (${d.licenseExpiry})` }]);
  return d;
}

const UNDERWAY = sql`(${trips.status} in ('dispatched','running','arrived') or (${trips.status} = 'on_hold' and ${trips.heldFromStatus} in ('dispatched','running','arrived')))`;

async function assertVehicleFree(tx: Transaction, vehicleId: string, tripId: string, reg: string): Promise<void> {
  const other = (await tx.select({ code: trips.code }).from(trips).where(and(eq(trips.vehicleId, vehicleId), ne(trips.id, tripId), isNull(trips.deletedAt), UNDERWAY)))[0];
  if (other) throw Errors.conflict(`${reg} is already on trip ${other.code}.`);
}

async function assertDriverFree(tx: Transaction, driverId: string, tripId: string): Promise<void> {
  const other = (await tx.select({ code: trips.code }).from(trips).where(and(eq(trips.driverId, driverId), ne(trips.id, tripId), isNull(trips.deletedAt), UNDERWAY)))[0];
  if (other) throw Errors.conflict(`The driver is already on trip ${other.code}.`);
}

/** Odometer and fuel level now: from GPS when it reports them, otherwise the vehicle record. */
async function vehicleReading(tx: Transaction, vehicleId: string): Promise<{ odometerKm: string | null; fuelPct: number | null }> {
  const state = (await tx.select({ odometerKm: vehicleStates.odometerKm, fuelPct: vehicleStates.fuelLevelPct }).from(vehicleStates).where(eq(vehicleStates.vehicleId, vehicleId)))[0];
  if (state?.odometerKm) return { odometerKm: state.odometerKm, fuelPct: state.fuelPct };
  const v = (await tx.select({ odometerKm: vehicles.odometerKm }).from(vehicles).where(eq(vehicles.id, vehicleId)))[0];
  return { odometerKm: v?.odometerKm ?? null, fuelPct: state?.fuelPct ?? null };
}

/** Validated GPS distance driven by a vehicle between two times (null without positions). */
async function gpsDistance(tx: Transaction, vehicleId: string, from: Date, to: Date): Promise<string | null> {
  const rows = await tx
    .select({ latitude: telemetryPoints.latitude, longitude: telemetryPoints.longitude, ts: telemetryPoints.ts, speedKph: telemetryPoints.speedKph })
    .from(telemetryPoints)
    .where(and(eq(telemetryPoints.vehicleId, vehicleId), eq(telemetryPoints.quality, "ok"), gte(telemetryPoints.ts, from), lt(telemetryPoints.ts, new Date(to.getTime() + 1))))
    .orderBy(asc(telemetryPoints.ts));
  if (rows.length < 2) return null;
  return (Math.round(drivenDistanceKm(rows.map((r) => ({ ...r, timestamp: r.ts }))) * 10) / 10).toFixed(1);
}

async function idleStatusOf(tx: Transaction, vehicleId: string): Promise<"assigned" | "available"> {
  return (await currentDriverOf(tx, vehicleId)) ? "assigned" : "available";
}

async function setOperational(tx: Transaction, vehicleId: string, status: "on_trip"): Promise<void> {
  await tx.update(vehicles).set({ operationalStatus: status, version: bumpVersion(vehicles.version) }).where(eq(vehicles.id, vehicleId));
}

/** After a trip: back to "assigned" (has a driver) or "available", unless sent to maintenance meanwhile. */
async function releaseVehicle(tx: Transaction, vehicleId: string): Promise<void> {
  await tx
    .update(vehicles)
    .set({ operationalStatus: await idleStatusOf(tx, vehicleId), version: bumpVersion(vehicles.version) })
    .where(and(eq(vehicles.id, vehicleId), eq(vehicles.operationalStatus, "on_trip")));
}
