import "server-only";
import type {
  AssignTripRequest,
  IndentType,
  Page,
  StopActionRequest,
  SwapVehicleRequest,
  TrackResponse,
  TripActionName,
  TripCustomField,
  TripDetail,
  TripInput,
  TripListItem,
  TripListQuery,
  TripStats,
  TripStopInput,
  TripUpdate,
} from "@vms/contracts";
import {
  CLOSED_TRIP_STATUSES,
  canSwapVehicle,
  dayOf,
  fixed,
  fixedOrNull,
  lrCopyBlockReason,
  nextTripStatus,
  normalizeRegistration,
  pathLengthKm,
  ROAD_FACTOR,
  shortPlaceName,
  sumDecimals,
  type RateType,
  type TripAction,
  type TripStatus,
  TripTransitionError,
  tripIncome,
  uuidv7,
  zonedMidnight,
} from "@vms/domain";
import type { Permission } from "@vms/permissions";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import { type AuthContext, requestContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, type Doc, isUniqueViolation, lockFor, sys, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, definedOnly, found, likeRegex } from "@/server/core/query";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";
import { postAutomatic } from "@/server/modules/finance/postings";
import { assertBranchUsable } from "@/server/modules/fleet/vehicles.service";
import { myDriverIds } from "@/server/modules/auth/self-scope";
import { filesService } from "@/server/modules/files/files.service";
import { paymentQuestionsService, seesPaymentQuestions } from "./payment-questions.service";
import { tripProgress } from "./trip-progress";
import { billingView, deskBillingView, paymentFilter, type StoredBilling } from "./trip-billing";
import { type SegmentGps, sampledTrack, segmentDistanceKm } from "../tracking/distance";
import { nextTenantCounter } from "@/server/core/counters";
import { buildJourney, stopPoint } from "./route-estimate";

// Port of apps/api/src/modules/trips/trips.service.ts. Methods keep their old names and parameters
// minus the `tx: Transaction` argument (the transaction is ambient: core/mongo.ts tx()).

/** A trips document (the Drizzle row; numeric columns are decimal strings). */
export interface TripRow {
  _id: string;
  id: string;
  tenantId: string;
  vendorId: string;
  branchId: string | null;
  code: string;
  lrNumber: string | null;
  ewayBillNumber: string | null;
  customerId: string | null;
  status: string;
  heldFromStatus: string | null;
  vehicleId: string | null;
  driverId: string | null;
  plannedDepartureAt: Date | null;
  expectedArrivalAt: Date | null;
  dispatchedAt: Date | null;
  startedAt: Date | null;
  arrivedAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  originName?: string | null;
  destinationName?: string | null;
  closeReason: string | null;
  cargoDescription: string | null;
  cargoWeightTonnes: string | null;
  packages: number | null;
  estimatedDistanceKm: string | null;
  actualDistanceKm: string | null;
  distanceSource: string | null;
  startOdometerKm: string | null;
  endOdometerKm: string | null;
  rateType: string | null;
  rateAmount: string | null;
  incomeAmount: string | null;
  currency: string;
  notes: string | null;
  /** Extra name/value details entered on the trip form (bounded, typed; see tripCustomField). */
  customFields?: TripCustomField[];
  /** Absent on trips made before the field existed: those are Actual. */
  indentType?: IndentType;
  /** 3PL (external client) load. Absent = false. */
  thirdParty?: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
  /** Derived: the trip occupies its vehicle and driver (backs the one-active-trip unique indexes). */
  underway: boolean;
  /** Payment status (see trip-billing.ts); null until finance sets it. */
  billing?: StoredBilling | null;
}

interface StopRow {
  _id: string;
  id: string;
  tenantId: string;
  vendorId: string;
  tripId: string;
  seq: number;
  kind: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  customerSiteId: string | null;
  geofenceId: string | null;
  radiusM: number;
  plannedAt: Date | null;
  arrivedAt: Date | null;
  departedAt: Date | null;
  arrivalSource: string | null;
  unloadStartedAt?: Date | null;
  unloadFinishedAt?: Date | null;
}

interface SegmentRow {
  _id: string;
  id: string;
  tripId: string;
  vehicleId: string;
  driverId: string | null;
  startsAt: Date;
  endsAt: Date | null;
  startOdometerKm: string | null;
  endOdometerKm: string | null;
  startFuelPct: number | null;
  endFuelPct: number | null;
  gpsDistanceKm: string | null;
  endReason: string | null;
  gps?: SegmentGps | null;
}

interface EventRow {
  _id: string;
  id: string;
  tripId: string;
  type: string;
  at: Date;
  source: string;
  actorName: string | null;
  payload: Record<string, unknown>;
  recordedAt: Date;
}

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
const LATE_EDITABLE = new Set(["lrNumber", "ewayBillNumber", "expectedArrivalAt", "cargoDescription", "cargoWeightTonnes", "packages", "rateType", "rateAmount", "notes", "customFields", "indentType", "thirdParty", "version"]);

const CLOSED = CLOSED_TRIP_STATUSES as readonly string[];
const UNDERWAY_STATUSES = ["dispatched", "running", "arrived"];

export interface ActionOptions {
  at?: Date;
  reason?: string | null;
  odometerKm?: string | null;
  /** Who acted: the user, or the GPS engine. */
  source?: "user" | "gps" | "system";
  /** Extra details for the timeline (e.g. the geofence that detected the arrival). */
  details?: Record<string, unknown>;
}

const NOTHING: Filter<Doc> = { _id: { $exists: false } };

export class TripsService {
  // ── reads ──

  list(actor: AuthContext, query: TripListQuery & { limit: number }): Promise<Page<TripListItem>> {
    return tx(async () => {
      const filters: Filter<Doc>[] = [{ deletedAt: null }];
      const history = query.view === "history" || query.view === "all";
      // Stored on every write (trips' derived fields), so the sort walks an index:
      // historyAt = coalesce(completed, cancelled, planned departure, created) for history views,
      // sortAt = coalesce(planned departure, created) otherwise.
      const key = history ? "historyAt" : "sortAt";
      if (query.view === "active") filters.push({ status: { $in: ["dispatched", "running", "arrived", "on_hold"] } });
      if (query.view === "upcoming") filters.push({ status: { $in: ["draft", "scheduled", "assigned"] } });
      if (query.view === "history") filters.push({ status: { $in: ["completed", "cancelled", "aborted"] } });
      if (query.status) filters.push({ status: query.status });
      if (query.vendorId) filters.push({ vendorId: query.vendorId });
      if (query.vehicleId) {
        const swappedOn = await col("trip_segments").distinct("tripId", { vehicleId: query.vehicleId });
        filters.push({ $or: [{ vehicleId: query.vehicleId }, { _id: { $in: swappedOn } }] });
      }
      if (query.driverId) filters.push({ driverId: query.driverId });
      if (query.customerId) filters.push({ customerId: query.customerId });
      if (query.thirdParty) filters.push(query.thirdParty === "true" ? { thirdParty: true } : { thirdParty: { $ne: true } });
      if (query.indentType) filters.push(query.indentType === "additional" ? { indentType: "additional" } : { indentType: { $ne: "additional" } });
      if (query.search) {
        const re = likeRegex(query.search);
        // The vehicle number finds the trip too. Only the vehicle ids are looked up here; the scope
        // filters of this query (client, desk, self) still apply to the trips they match.
        const plate = normalizeRegistration(query.search);
        const vehicles = plate.length >= 2
          ? await col("vehicles")
              .find({ registrationNumber: likeRegex(plate), deletedAt: null }, { projection: { _id: 1 }, limit: 1000 })
              .toArray()
          : [];
        filters.push({ $or: [{ code: re }, { lrNumber: re }, ...(vehicles.length ? [{ vehicleId: { $in: vehicles.map((v) => v._id as unknown as string) } }] : [])] });
      }
      if (query.delayed === "true") filters.push(delayedFilter());
      if (query.payment) filters.push(paymentFilter(query.payment, (await tenantSettings()).today));
      if (actor.scope === "self") filters.push(await this.selfFilter(actor));

      const range: Filter<Doc>[] = [];
      if (query.from) range.push({ [key]: { $gte: new Date(query.from) } });
      if (query.to) range.push({ [key]: { $lt: new Date(query.to) } });
      if (query.cursor) {
        const [at, id] = query.cursor.split("|");
        const atDate = new Date(at ?? "");
        if (Number.isNaN(atDate.getTime()) || !id) throw Errors.validation([{ path: "cursor", message: "Invalid cursor" }]);
        // Row comparison (sort_at, id) < / > (cursor_at, cursor_id)
        range.push(
          history
            ? { $or: [{ [key]: { $lt: atDate } }, { [key]: atDate, _id: { $lt: id } }] }
            : { $or: [{ [key]: { $gt: atDate } }, { [key]: atDate, _id: { $gt: id } }] },
        );
      }
      const dir = history ? -1 : 1;
      const rows = (await col("trips")
        .find({ $and: [...filters, ...range] }, { sort: { [key]: dir, _id: dir }, limit: query.limit + 1 })
        .toArray()) as unknown as (TripRow & { sortAt: Date; historyAt: Date })[];
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      const items = await this.enrich(page);
      // The payment lists of the office and finance also show the latest question about each trip.
      if (query.payment && seesPaymentQuestions(actor)) {
        const asked = await paymentQuestionsService.latestFor(items.map((t) => t.id));
        for (const t of items) t.paymentQuestion = asked.get(t.id);
      }
      return {
        items,
        nextCursor: rows.length > query.limit && last ? `${(history ? last.historyAt : last.sortAt).toISOString()}|${last._id}` : null,
      };
    });
  }

  stats(actor: AuthContext): Promise<TripStats> {
    return tx(async () => {
      const settings = await tenantSettings();
      const scope = actor.scope === "self" ? await this.selfFilter(actor) : {};
      const byStatus = await col("trips").aggregate<{ _id: string; n: number }>([
        { $match: { $and: [{ deletedAt: null }, scope, { status: { $nin: ["completed", "cancelled", "aborted"] } }] } },
        { $group: { _id: "$status", n: { $sum: 1 } } },
      ]);
      const delayed = await col("trips").countDocuments({ $and: [{ deletedAt: null }, scope, delayedFilter()] });
      const dayStart = zonedMidnight(settings.today, settings.timezone);
      const dayEnd = zonedMidnight(addDays(settings.today, 1), settings.timezone);
      const done = (await col("trips")
        .find(
          { $and: [{ deletedAt: null }, scope, { status: "completed", completedAt: { $gte: dayStart, $lt: dayEnd } }] },
          { projection: { incomeAmount: 1, actualDistanceKm: 1 } },
        )
        .toArray()) as unknown as Pick<TripRow, "incomeAmount" | "actualDistanceKm">[];
      const n = (s: string) => byStatus.find((r) => r._id === s)?.n ?? 0;
      return {
        draft: n("draft"),
        scheduled: n("scheduled"),
        assigned: n("assigned"),
        dispatched: n("dispatched"),
        running: n("running"),
        arrived: n("arrived"),
        onHold: n("on_hold"),
        delayed,
        completedToday: done.length,
        incomeToday: actor.scope === "desk" ? null : fixed(sumDecimals(done.map((d) => d.incomeAmount)), 2),
        distanceTodayKm: fixed(sumDecimals(done.map((d) => d.actualDistanceKm)), 1),
      };
    });
  }

  get(actor: AuthContext, id: string): Promise<TripDetail> {
    return tx(async () => found((await this.loadMany(actor, [id]))[0], "Trip"));
  }

  /** Full details of the given trips the caller can see (missing ids are omitted). */
  async loadMany(actor: AuthContext, ids: string[], options: { eventLimit?: number; closedWithinDays?: number } = {}): Promise<TripDetail[]> {
    if (!ids.length) return [];
    const filters: Filter<Doc>[] = [{ _id: { $in: ids } }, { deletedAt: null }];
    // Devices keep open trips and recent history; older trips stay available online.
    if (options.closedWithinDays !== undefined) {
      const since = new Date(Date.now() - options.closedWithinDays * 86_400_000);
      filters.push({
        $or: [
          { status: { $nin: ["completed", "cancelled", "aborted"] } },
          { $expr: { $gt: [{ $ifNull: ["$completedAt", { $ifNull: ["$cancelledAt", "$updatedAt"] }] }, since] } },
        ],
      });
    }
    if (actor.scope === "self") filters.push(await this.selfFilter(actor));
    const rows = (await col("trips").find({ $and: filters }).toArray()) as unknown as TripRow[];
    if (!rows.length) return [];
    const visible = rows.map((r) => r._id);
    const items = await this.enrich(rows);
    const stopRows = (await col("trip_stops").find({ tripId: { $in: visible } }, { sort: { seq: 1 } }).toArray()) as unknown as StopRow[];
    const segRows = (await col("trip_segments").find({ tripId: { $in: visible } }, { sort: { startsAt: 1 } }).toArray()) as unknown as SegmentRow[];
    const segVehicles = await col("vehicles")
      .find({ _id: { $in: [...new Set(segRows.map((s) => s.vehicleId))] } }, { projection: { registrationNumber: 1 } })
      .toArray();
    const segDriverIds = [...new Set(segRows.map((s) => s.driverId).filter((d): d is string => !!d))];
    const segDrivers = segDriverIds.length ? await col("drivers").find({ _id: { $in: segDriverIds } }, { projection: { name: 1 } }).toArray() : [];
    const eventRows = (await col("trip_events").find({ tripId: { $in: visible } }, { sort: { at: 1, recordedAt: 1 } }).toArray()) as unknown as EventRow[];
    const branchIds = rows.map((r) => r.branchId).filter((b): b is string => !!b);
    const branchRows = branchIds.length ? await col("branches").find({ _id: { $in: branchIds } }, { projection: { name: 1 } }).toArray() : [];
    const vehicleIds = rows.map((r) => r.vehicleId).filter((v): v is string => !!v);
    const states = vehicleIds.length ? await col("vehicle_states").find({ vehicleId: { $in: vehicleIds } }).toArray() : [];

    const desk = actor.scope === "desk";
    return rows.map((t, i) => {
      const state = t.vehicleId && !CLOSED.includes(t.status) ? states.find((s) => s.vehicleId === t.vehicleId) : undefined;
      let events = eventRows.filter((e) => e.tripId === t._id);
      if (options.eventLimit && events.length > options.eventLimit) events = events.slice(-options.eventLimit);
      const branch = branchRows.find((b) => b._id === t.branchId);
      const detail: TripDetail = {
        ...items[i]!,
        branch: branch ? { id: String(branch._id), name: String(branch.name) } : null,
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
        customFields: (t.customFields ?? []).map((f) => ({ label: f.label, type: f.type, value: f.value })),
        stops: stopRows.filter((s) => s.tripId === t._id).map(stopItem),
        // Inner join on vehicles: a segment whose vehicle the caller cannot see is left out.
        segments: segRows
          .filter((s) => s.tripId === t._id)
          .flatMap((s) => {
            const v = segVehicles.find((x) => x._id === s.vehicleId);
            if (!v) return [];
            const d = s.driverId ? segDrivers.find((x) => x._id === s.driverId) : undefined;
            return [
              {
                id: s._id,
                vehicle: { id: s.vehicleId, registrationNumber: String(v.registrationNumber) },
                driver: s.driverId && d ? { id: s.driverId, name: String(d.name) } : null,
                startsAt: s.startsAt.toISOString(),
                endsAt: s.endsAt?.toISOString() ?? null,
                startOdometerKm: s.startOdometerKm,
                endOdometerKm: s.endOdometerKm,
                gpsDistanceKm: s.gpsDistanceKm,
                endReason: s.endReason,
              },
            ];
          }),
        events: events.map((e) => ({
          id: e._id,
          type: e.type,
          at: e.at.toISOString(),
          source: e.source as "user" | "gps" | "system",
          actorName: e.actorName,
          payload: e.payload as Record<string, unknown>,
        })),
        live: state
          ? {
              latitude: state.latitude as number,
              longitude: state.longitude as number,
              speedKph: (state.speedKph as number | null) ?? null,
              heading: (state.heading as number | null) ?? null,
              lastAt: (state.lastAt as Date).toISOString(),
              connectivity: state.connectivity as "online" | "stale" | "offline",
            }
          : null,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      };
      return desk ? deskDetail(detail) : detail;
    });
  }

  /** GPS track of the trip: every vehicle segment, thinned by time to about `maxPoints`. */
  track(actor: AuthContext, id: string, maxPoints = 2000): Promise<TrackResponse> {
    return tx(async () => {
      const [trip] = await this.loadMany(actor, [id], { eventLimit: 1 });
      if (!trip) throw Errors.notFound("Trip");
      const latest = new Date(Date.now() + 10 * 60_000); // an open segment: positions up to now (devices may run a little ahead)
      return sampledTrack(
        trip.segments.map((s) => ({ vehicleId: s.vehicle.id, from: new Date(s.startsAt), to: s.endsAt ? new Date(new Date(s.endsAt).getTime() - 1) : latest })),
        maxPoints,
      );
    });
  }

  // ── planning ──

  async create(actor: AuthContext, input: TripInput): Promise<TripDetail> {
    const id = input.id ?? uuidv7();
    await tx(async () => {
      if (actor.scope === "desk") {
        assertDeskInput(actor, input, true);
        input = { ...input, thirdParty: isExternalClient(actor, input.customerId) };
      }
      const vendorId = await this.vendorFor(actor, input);
      await assertVendorUsable(vendorId);
      if (input.branchId) await assertBranchUsable(input.branchId);
      if (input.customerId) await assertCustomer(input.customerId);
      const stops = await resolveStops(input.stops);
      const settings = await tenantSettings();
      // The year in the tenant's time zone: 1 January 00:10 in India is still 2026 in UTC.
      const year = settings.today.slice(0, 4);
      const n = await nextTenantCounter(actor.tenantId!, `trip:${year}`);
      const code = `TRP-${year}-${String(n).padStart(6, "0")}`;
      const estimated = fixedOrNull(input.estimatedDistanceKm ?? estimateDistance(stops), 1);
      const status: TripStatus = input.draft || !input.plannedDepartureAt ? "draft" : "scheduled";
      const plannedDepartureAt = input.plannedDepartureAt ? new Date(input.plannedDepartureAt) : null;
      const expectedArrivalAt = input.expectedArrivalAt ? new Date(input.expectedArrivalAt) : null;
      checkTimes(plannedDepartureAt, expectedArrivalAt);
      try {
        await col("trips").insertOne({
          _id: id,
          id,
          tenantId: actor.tenantId!,
          vendorId,
          branchId: input.branchId ?? null,
          code,
          lrNumber: input.lrNumber ?? null,
          ewayBillNumber: input.ewayBillNumber ?? null,
          customerId: input.customerId ?? null,
          status,
          heldFromStatus: null,
          vehicleId: null,
          driverId: null,
          plannedDepartureAt,
          expectedArrivalAt,
          dispatchedAt: null,
          startedAt: null,
          arrivedAt: null,
          completedAt: null,
          cancelledAt: null,
          closeReason: null,
          cargoDescription: input.cargoDescription ?? null,
          cargoWeightTonnes: fixedOrNull(input.cargoWeightTonnes, 2),
          packages: input.packages ?? null,
          estimatedDistanceKm: estimated,
          ...stopEnds(stops),
          actualDistanceKm: null,
          distanceSource: null,
          startOdometerKm: null,
          endOdometerKm: null,
          rateType: input.rateType ?? null,
          rateAmount: fixedOrNull(input.rateAmount, 2),
          incomeAmount: fixedOrNull(tripIncome((input.rateType ?? null) as RateType | null, input.rateAmount ?? null, estimated, input.cargoWeightTonnes ?? null), 2),
          currency: settings.currency,
          notes: input.notes ?? null,
          customFields: input.customFields ?? [],
          indentType: input.indentType ?? "actual",
          thirdParty: input.thirdParty ?? false,
          createdBy: actor.system ? null : actor.userId,
          updatedBy: actor.system ? null : actor.userId,
          version: 1,
          deletedAt: null,
          underway: false,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`LR number ${input.lrNumber} is already used on another trip.`);
        throw err;
      }
      await insertStops(actor.tenantId!, vendorId, id, stops);
      const trip = await lockTrip(id);
      await this.timeline(trip, "created", new Date(), { code, status });
      await auditService.record({
        action: "trip.created",
        entityType: "trip",
        entityId: id,
        after: { code, vendorId, status, ...(input.customFields?.length ? { customFields: input.customFields } : {}) },
      });
      await eventsService.emit({ type: "trip.created", aggregateType: "trip", aggregateId: id, vendorId, payload: { tripId: id, code, status } });
      if (input.vehicleId) await this.assignTx(actor, trip, { vehicleId: input.vehicleId, driverId: input.driverId ?? null });
    });
    return this.get(actor, id);
  }

  async update(actor: AuthContext, id: string, input: TripUpdate): Promise<TripDetail> {
    await tx(async () => {
      const trip = await this.lockVisible(actor, id);
      assertVersion(trip, input.version);
      if (actor.scope === "desk") {
        assertDeskInput(actor, input, false);
        if (input.customerId !== undefined) input = { ...input, thirdParty: isExternalClient(actor, input.customerId) };
        else if (input.thirdParty !== undefined) input = { ...input, thirdParty: undefined };
        if (input.vendorId !== undefined && input.vendorId !== trip.vendorId) throw Errors.validation([{ path: "vendorId", message: "The truck owner follows the truck" }]);
      }
      const status = trip.status as TripStatus;
      if (CLOSED.includes(status)) throw Errors.conflict("A closed trip cannot be changed.");
      const planning = ["draft", "scheduled", "assigned"].includes(status) || (status === "on_hold" && ["scheduled", "assigned"].includes(trip.heldFromStatus ?? ""));
      if (!planning) {
        const locked = Object.keys(definedOnly(input)).filter((k) => !LATE_EDITABLE.has(k));
        if (locked.length) throw Errors.conflict("The route, vendor and departure cannot change once the trip is dispatched.");
      }
      if (input.vendorId && input.vendorId !== trip.vendorId) {
        if (trip.vehicleId) throw Errors.conflict("Unassign the vehicle before moving the trip to another vendor.");
        await assertVendorUsable(input.vendorId);
      }
      if (input.branchId) await assertBranchUsable(input.branchId);
      if (input.customerId) await assertCustomer(input.customerId);
      const vendorId = input.vendorId ?? trip.vendorId;
      let estimated = input.estimatedDistanceKm !== undefined ? fixedOrNull(input.estimatedDistanceKm, 1) : trip.estimatedDistanceKm;
      let ends: Partial<TripRow> = {};
      if (input.stops) {
        const current = (await col("trip_stops").find({ tripId: id }, { sort: { seq: 1 } }).toArray()) as unknown as StopRow[];
        if (current.some((s) => s.arrivedAt || s.departedAt || s.unloadStartedAt || s.unloadFinishedAt)) {
          throw Errors.conflict("The route cannot change after a stop has been reached. Change the route from the trip page.");
        }
        const stops = await resolveStops(keepPlaceDetails(input.stops, current));
        await col("trip_stops").deleteMany({ tripId: id });
        await insertStops(trip.tenantId, vendorId, id, stops);
        ends = stopEnds(stops);
        if (input.estimatedDistanceKm === undefined) estimated = fixedOrNull(estimateDistance(stops), 1) ?? trip.estimatedDistanceKm;
      }
      const { stops: _stops, version: _version, plannedDepartureAt, expectedArrivalAt, ...fields } = input;
      const patch: Partial<TripRow> = {
        ...(definedOnly(fields) as Partial<TripRow>),
        ...(fields.cargoWeightTonnes !== undefined ? { cargoWeightTonnes: fixedOrNull(fields.cargoWeightTonnes, 2) } : {}),
        ...(fields.rateAmount !== undefined ? { rateAmount: fixedOrNull(fields.rateAmount, 2) } : {}),
        ...(plannedDepartureAt !== undefined ? { plannedDepartureAt: plannedDepartureAt ? new Date(plannedDepartureAt) : null } : {}),
        ...(expectedArrivalAt !== undefined ? { expectedArrivalAt: expectedArrivalAt ? new Date(expectedArrivalAt) : null } : {}),
        estimatedDistanceKm: estimated,
        ...ends,
      };
      const rateType = (input.rateType !== undefined ? input.rateType : trip.rateType) as RateType | null;
      const rateAmount = input.rateAmount !== undefined ? input.rateAmount : trip.rateAmount;
      const weight = input.cargoWeightTonnes !== undefined ? input.cargoWeightTonnes : trip.cargoWeightTonnes;
      patch.incomeAmount = fixedOrNull(tripIncome(rateType, rateAmount, trip.actualDistanceKm ?? estimated, weight), 2);
      checkTimes(
        patch.plannedDepartureAt !== undefined ? patch.plannedDepartureAt : trip.plannedDepartureAt,
        patch.expectedArrivalAt !== undefined ? patch.expectedArrivalAt : trip.expectedArrivalAt,
      );
      try {
        await setTrip(trip, { ...patch, updatedBy: actor.system ? null : actor.userId });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`LR number ${input.lrNumber} is already used on another trip.`);
        throw err;
      }
      const changed = Object.keys(definedOnly(input)).filter((k) => k !== "version");
      await this.timeline(trip, "updated", new Date(), { fields: changed });
      await auditService.record({ action: "trip.updated", entityType: "trip", entityId: id, after: { fields: changed } });
    });
    return this.get(actor, id);
  }

  // ── assignment ──

  async assign(actor: AuthContext, id: string, input: AssignTripRequest): Promise<TripDetail> {
    await tx(async () => {
      const trip = await this.lockVisible(actor, id);
      assertVersion(trip, input.version);
      await this.assignTx(actor, trip, { vehicleId: input.vehicleId, driverId: input.driverId ?? null });
    });
    return this.get(actor, id);
  }

  private async assignTx(actor: AuthContext, trip: TripRow, input: { vehicleId: string; driverId: string | null }): Promise<void> {
    const status = nextOrFail(trip.status as TripStatus, "assign");
    if (!trip.plannedDepartureAt) throw Errors.validation([{ path: "plannedDepartureAt", message: "Plan the departure before assigning a vehicle" }]);
    // A Trip Desk picks any truck of the tenant: the trip then belongs to the truck's owner.
    const desk = actor.scope === "desk";
    const vehicle = await usableVehicle(input.vehicleId, desk ? null : trip.vendorId);
    const vendorId = desk ? vehicle.vendorId : trip.vendorId;
    // One open trip per vehicle: concurrent assignments of one vehicle take turns on its lock.
    await lockFor(`vehicle:${vehicle._id}`);
    await assertVehicleFree(vehicle._id, trip._id, vehicle.registrationNumber, "assign");
    const defaultDriver = await currentDriverOf(vehicle._id);
    const driver = await usableDriver(input.driverId ?? defaultDriver, vendorId, trip.plannedDepartureAt);
    // The driver (default or a replacement for this trip) must not be out on another trip; a
    // replacement never becomes the vehicle's default driver.
    await assertDriverFree(driver._id, trip._id);
    await setTrip(trip, { status, vehicleId: vehicle._id, driverId: driver._id, ...(vendorId !== trip.vendorId ? { vendorId } : {}), updatedBy: actor.system ? null : actor.userId });
    if (vendorId !== trip.vendorId) await col("trip_stops").updateMany({ tripId: trip._id }, { $set: { vendorId } });
    const payload = { tripId: trip._id, vehicleId: vehicle._id, registrationNumber: vehicle.registrationNumber, driverId: driver._id, driverName: driver.name };
    // The trip may just have moved to another truck owner: record it under the owner it has now.
    await this.timeline({ ...trip, vendorId }, "assign", new Date(), payload);
    await auditService.record({ action: "trip.assigned", entityType: "trip", entityId: trip._id, before: { vehicleId: trip.vehicleId, driverId: trip.driverId }, after: payload });
    await eventsService.emit({ type: "trip.assigned", aggregateType: "trip", aggregateId: trip._id, vendorId, payload });
  }

  // ── lifecycle ──

  async act(actor: AuthContext, id: string, action: TripActionName, input: { at?: string; reason?: string | null; odometerKm?: string | null; version: number }): Promise<TripDetail> {
    if (!actor.permissions.has(ACTION_PERMISSION[action])) throw Errors.forbidden();
    await tx(async () => {
      const trip = await this.lockVisible(actor, id);
      assertVersion(trip, input.version);
      await this.actTx(trip, action, { at: input.at ? new Date(input.at) : undefined, reason: input.reason ?? null, odometerKm: input.odometerKm ?? null, source: "user" });
    });
    return this.get(actor, id);
  }

  /** Apply a lifecycle action inside a transaction (also used by the GPS engine). */
  async actTx(trip: TripRow, action: TripAction, opts: ActionOptions = {}): Promise<TripRow> {
    return tx(async () => {
      const from = trip.status as TripStatus;
      const to = nextOrFail(from, action, (trip.heldFromStatus as TripStatus | null) ?? null);
      const at = when(opts.at);
      if (NEEDS_REASON.includes(action) && !opts.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
      // Completing is a user step (also from the board and the desk); only the Excel import writes completed trips, directly.
      if (action === "complete") {
        const blocked = lrCopyBlockReason(action, (await filesService.ownersWithFiles("trip", [trip._id])).has(trip._id));
        if (blocked) throw Errors.conflict(blocked);
      }
      const patch: Partial<TripRow> = { status: to };
      const userId = currentUserId();
      const odometerIn = fixedOrNull(opts.odometerKm ?? null, 1);

      switch (action) {
        case "schedule":
          if (!trip.plannedDepartureAt) throw Errors.validation([{ path: "plannedDepartureAt", message: "Plan the departure first" }]);
          break;
        case "unassign":
          Object.assign(patch, { vehicleId: null, driverId: null });
          break;
        case "dispatch":
          await this.claimVehicle(trip);
          patch.dispatchedAt = at;
          break;
        case "start": {
          if (!trip.vehicleId) throw Errors.conflict("Assign a vehicle before starting the trip.");
          if (from === "assigned") {
            await this.claimVehicle(trip);
            patch.dispatchedAt = at;
          }
          const reading = await vehicleReading(trip.vehicleId);
          const odometer = odometerIn ?? reading.odometerKm;
          const segId = uuidv7();
          await col("trip_segments").insertOne({
            _id: segId,
            id: segId,
            tenantId: trip.tenantId,
            vendorId: trip.vendorId,
            tripId: trip._id,
            vehicleId: trip.vehicleId,
            driverId: trip.driverId,
            startsAt: at,
            startOdometerKm: odometer,
            startFuelPct: reading.fuelPct,
            createdBy: userId,
          });
          await setOperational(trip.vehicleId, "on_trip");
          Object.assign(patch, { startedAt: at, startOdometerKm: odometer });
          // Leaving now: the pickup is done.
          await col("trip_stops").updateMany({ tripId: trip._id, kind: "pickup" }, [
            {
              $set: {
                arrivedAt: { $ifNull: ["$arrivedAt", at] },
                departedAt: { $ifNull: ["$departedAt", at] },
                arrivalSource: { $ifNull: ["$arrivalSource", "manual"] },
                updatedAt: "$$NOW",
              },
            },
          ]);
          break;
        }
        case "arrive":
          if (trip.startedAt && at < trip.startedAt) throw Errors.validation([{ path: "at", message: "Arrival cannot be before the start" }]);
          patch.arrivedAt = at;
          await col("trip_stops").updateMany({ tripId: trip._id, kind: "drop" }, [
            {
              $set: {
                arrivedAt: { $ifNull: ["$arrivedAt", at] },
                arrivalSource: { $ifNull: ["$arrivalSource", opts.source === "gps" ? "gps" : "manual"] },
                updatedAt: "$$NOW",
              },
            },
          ]);
          break;
        case "complete":
        case "abort": {
          const closed = await this.closeSegments(trip, at, action === "complete" ? "Trip completed" : `Trip aborted: ${opts.reason}`, odometerIn);
          Object.assign(patch, closed);
          if (action === "complete") {
            patch.completedAt = at;
            await col("trip_stops").updateMany({ tripId: trip._id, kind: "drop" }, [{ $set: { departedAt: { $ifNull: ["$departedAt", at] }, updatedAt: "$$NOW" } }]);
          } else {
            Object.assign(patch, { cancelledAt: at, closeReason: opts.reason });
          }
          patch.incomeAmount = fixedOrNull(tripIncome(trip.rateType as RateType | null, trip.rateAmount, closed.actualDistanceKm ?? trip.estimatedDistanceKm, trip.cargoWeightTonnes), 2);
          if (trip.vehicleId) await releaseVehicle(trip.vehicleId);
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

      await setTrip(trip, { ...patch, updatedBy: userId });
      const payload = { tripId: trip._id, code: trip.code, from, to, ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.details ?? {}) };
      await this.timeline(trip, action, at, payload, opts.source);
      // Freight income is earned when the trip is completed (accrual); invoices bill it later.
      if (action === "complete" && patch.incomeAmount && Number(patch.incomeAmount) > 0) {
        await postAutomatic({
          tenantId: trip.tenantId,
          vendorId: trip.vendorId,
          kind: "income",
          categoryCode: "freight",
          source: "trip",
          sourceId: trip._id,
          at,
          amount: patch.incomeAmount,
          total: patch.incomeAmount,
          vehicleId: trip.vehicleId,
          tripId: trip._id,
          driverId: trip.driverId,
          customerId: trip.customerId,
          reference: trip.lrNumber ?? trip.code,
          description: `Freight ${trip.code}`,
        });
      }
      await auditService.record({ action: EVENT_NAMES[action], entityType: "trip", entityId: trip._id, before: { status: from }, after: payload });
      await eventsService.emit({ type: EVENT_NAMES[action], aggregateType: "trip", aggregateId: trip._id, vendorId: trip.vendorId, payload: { ...payload, at: at.toISOString() } });
      return lockTrip(trip._id);
    });
  }

  /** Replace the vehicle of a dispatched or running trip, keeping the history (specification 07). */
  async swapVehicle(actor: AuthContext, id: string, input: SwapVehicleRequest): Promise<TripDetail> {
    await tx(async () => {
      const trip = await this.lockVisible(actor, id);
      assertVersion(trip, input.version);
      if (!canSwapVehicle(trip.status as TripStatus, trip.heldFromStatus as TripStatus | null)) {
        throw Errors.conflict("The vehicle can be swapped only on a dispatched or running trip.");
      }
      if (input.vehicleId === trip.vehicleId) throw Errors.validation([{ path: "vehicleId", message: "Choose a different vehicle" }]);
      const at = when(input.at ? new Date(input.at) : undefined);
      const vehicle = await usableVehicle(input.vehicleId, trip.vendorId);
      const driver = input.driverId ? await usableDriver(input.driverId, trip.vendorId, at) : null;
      const driverId = driver?._id ?? trip.driverId;
      await assertVehicleFree(vehicle._id, trip._id, vehicle.registrationNumber);
      if (driverId && driverId !== trip.driverId) await assertDriverFree(driverId, trip._id);

      const oldVehicleId = trip.vehicleId!;
      const before = await vehicleReading(oldVehicleId);
      const odometerIn = fixedOrNull(input.odometerKm ?? null, 1);
      const running = (trip.status === "on_hold" ? trip.heldFromStatus : trip.status) === "running";
      let closedKm: string | null = null;
      if (running) {
        const open = (await col("trip_segments").findOne({ tripId: trip._id, endsAt: null })) as unknown as SegmentRow | null;
        if (open) {
          checkSegmentRange(open.startsAt, at);
          const km = await segmentDistanceKm(open, at);
          closedKm = km;
          await col("trip_segments").updateOne(
            { _id: open._id },
            { $set: { endsAt: at, endOdometerKm: odometerIn ?? before.odometerKm, endFuelPct: before.fuelPct, gpsDistanceKm: km, endReason: input.reason, endedBy: currentUserId() } },
          );
        }
        const after = await vehicleReading(vehicle._id);
        const segId = uuidv7();
        await col("trip_segments").insertOne({
          _id: segId,
          id: segId,
          tenantId: trip.tenantId,
          vendorId: trip.vendorId,
          tripId: trip._id,
          vehicleId: vehicle._id,
          driverId,
          startsAt: at,
          startOdometerKm: after.odometerKm,
          startFuelPct: after.fuelPct,
          createdBy: currentUserId(),
        });
        await setOperational(vehicle._id, "on_trip");
      }
      await col("vehicles").updateOne(
        { _id: oldVehicleId, operationalStatus: { $ne: "maintenance" } },
        { $set: { operationalStatus: input.sendToMaintenance ? "maintenance" : await idleStatusOf(oldVehicleId) }, $inc: bumpVersion },
      );
      try {
        await setTrip(trip, { vehicleId: vehicle._id, driverId, updatedBy: currentUserId() });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`${vehicle.registrationNumber} is already on another trip.`);
        throw err;
      }
      const payload = {
        tripId: trip._id,
        code: trip.code,
        fromVehicleId: oldVehicleId,
        toVehicleId: vehicle._id,
        toRegistrationNumber: vehicle.registrationNumber,
        driverId,
        reason: input.reason,
        odometerKm: odometerIn ?? before.odometerKm,
        fuelPct: before.fuelPct,
        segmentDistanceKm: closedKm,
        sentToMaintenance: input.sendToMaintenance,
      };
      await this.timeline(trip, "vehicle_swapped", at, payload);
      await auditService.record({ action: "trip.vehicle_swapped", entityType: "trip", entityId: trip._id, before: { vehicleId: oldVehicleId }, after: payload });
      await eventsService.emit({ type: "trip.vehicle_swapped", aggregateType: "trip", aggregateId: trip._id, vendorId: trip.vendorId, payload });
    });
    return this.get(actor, id);
  }

  /** Record arrival at / departure from a stop (manually; the GPS engine does this automatically). */
  async stopAction(actor: AuthContext, id: string, stopId: string, input: StopActionRequest): Promise<TripDetail> {
    if (!actor.permissions.has("trip.complete") && !actor.permissions.has("trip.start")) throw Errors.forbidden();
    await tx(async () => {
      const trip = await this.lockVisible(actor, id);
      await this.stopActionTx(trip, stopId, input.action, when(input.at ? new Date(input.at) : undefined), "user");
    });
    return this.get(actor, id);
  }

  async stopActionTx(trip: TripRow, stopId: string, action: "arrive" | "depart" | "unload_start" | "unload_end", at: Date, source: "user" | "gps", details: Record<string, unknown> = {}): Promise<void> {
    return tx(async () => {
      const unloading = action === "unload_start" || action === "unload_end";
      // Unloading is recorded once the truck is at the destination: still "running" until someone marks it arrived.
      if (unloading ? trip.status !== "running" && trip.status !== "arrived" : trip.status !== "running") {
        throw Errors.conflict(unloading ? "Unloading is recorded while the trip is running or has arrived." : "Stops are recorded while the trip is running.");
      }
      const stop = found((await col("trip_stops").findOne({ _id: stopId, tripId: trip._id })) as unknown as StopRow | null, "Stop");
      if (unloading) {
        if (stop.kind !== "drop") throw Errors.conflict("Unloading is recorded on the drop stop.");
        if (!stop.arrivedAt) throw Errors.conflict("The truck has not reached the destination yet.");
        if (at < stop.arrivedAt) throw Errors.validation([{ path: "at", message: "Unloading cannot be before the truck reached the destination." }]);
        if (action === "unload_start") {
          if (stop.unloadStartedAt) return;
          await col("trip_stops").updateOne({ _id: stop._id }, { $set: { unloadStartedAt: at } });
        } else {
          if (stop.unloadFinishedAt) return;
          if (!stop.unloadStartedAt) throw Errors.conflict("Record when unloading started first.");
          if (at < stop.unloadStartedAt) throw Errors.validation([{ path: "at", message: "Unloading cannot finish before it started." }]);
          await col("trip_stops").updateOne({ _id: stop._id }, { $set: { unloadFinishedAt: at } });
        }
        await this.timeline(trip, action === "unload_start" ? "unloading_started" : "unloading_finished", at, { stopId: stop._id, stop: stop.name, kind: stop.kind, ...details }, source);
        await auditService.record({
          action: action === "unload_start" ? "trip.unloading_started" : "trip.unloading_finished",
          entityType: "trip",
          entityId: trip._id,
          after: { stopId: stop._id, stop: stop.name, at: at.toISOString() },
        });
        return;
      }
      if (action === "arrive") {
        if (stop.arrivedAt) return;
        await col("trip_stops").updateOne({ _id: stop._id }, { $set: { arrivedAt: at, arrivalSource: source === "gps" ? "gps" : "manual" } });
      } else {
        if (stop.departedAt) return;
        await col("trip_stops").updateOne({ _id: stop._id }, [
          {
            $set: {
              departedAt: at,
              arrivedAt: { $ifNull: ["$arrivedAt", at] },
              arrivalSource: { $ifNull: ["$arrivalSource", source === "gps" ? "gps" : "manual"] },
              updatedAt: "$$NOW",
            },
          },
        ]);
      }
      await this.timeline(trip, action === "arrive" ? "stop_arrived" : "stop_departed", at, { stopId: stop._id, stop: stop.name, kind: stop.kind, ...details }, source);
    });
  }

  /** The truck owner of a new trip: the one in the request, or for a desk the chosen truck's owner (else the own fleet). */
  private async vendorFor(actor: AuthContext, input: TripInput): Promise<string> {
    if (actor.scope !== "desk") {
      if (!input.vendorId) throw Errors.validation([{ path: "vendorId", message: "Choose the truck owner" }]);
      return input.vendorId;
    }
    let owner: string | null = null;
    if (input.vehicleId) {
      const v = await col("vehicles").findOne({ _id: input.vehicleId, deletedAt: null }, { projection: { vendorId: 1 } });
      if (!v) throw Errors.validation([{ path: "vehicleId", message: "Choose a vehicle you have access to" }]);
      owner = v.vendorId as string;
    } else {
      owner = ((await col("vendors").findOne({ code: "SMS", deletedAt: null }, { projection: { _id: 1 } }))?._id as string | undefined) ?? null;
      if (!owner) throw Errors.validation([{ path: "vehicleId", message: "Choose a truck: no own fleet is set up yet" }]);
    }
    if (input.vendorId && input.vendorId !== owner) throw Errors.validation([{ path: "vendorId", message: "The truck owner follows the truck" }]);
    return owner;
  }

  // ── internals ──

  private async timeline(trip: TripRow, type: string, at: Date, payload: Record<string, unknown>, source: "user" | "gps" | "system" = "user"): Promise<void> {
    const auth = requestContext.get()?.auth;
    const system = !auth || auth.system;
    const id = uuidv7();
    await col("trip_events").insertOne({
      _id: id,
      id,
      tenantId: trip.tenantId,
      vendorId: trip.vendorId,
      tripId: trip._id,
      type,
      at,
      source: system ? (source === "user" ? "system" : source) : source,
      actorId: system ? null : auth.userId,
      actorName: auth?.userName ?? null,
      payload,
      recordedAt: new Date(),
    });
  }

  /** The vehicle and driver must not be on another trip that is under way. */
  private async claimVehicle(trip: TripRow): Promise<void> {
    if (!trip.vehicleId || !trip.driverId) throw Errors.conflict("Assign a vehicle and a driver first.");
    const vehicle = await usableVehicle(trip.vehicleId, trip.vendorId);
    await assertVehicleFree(vehicle._id, trip._id, vehicle.registrationNumber);
    await assertDriverFree(trip.driverId, trip._id);
  }

  /** End the open segment; actual distance from GPS when every segment has it, otherwise the odometer. */
  private async closeSegments(trip: TripRow, at: Date, reason: string, odometerKm: string | null): Promise<Partial<TripRow>> {
    const open = (await col("trip_segments").findOne({ tripId: trip._id, endsAt: null })) as unknown as SegmentRow | null;
    if (open) {
      checkSegmentRange(open.startsAt, at);
      const reading = await vehicleReading(open.vehicleId);
      await col("trip_segments").updateOne(
        { _id: open._id },
        {
          $set: {
            endsAt: at,
            endOdometerKm: odometerKm ?? reading.odometerKm,
            endFuelPct: reading.fuelPct,
            gpsDistanceKm: await segmentDistanceKm(open, at),
            endReason: reason,
            endedBy: currentUserId(),
          },
        },
      );
    }
    const segments = (await col("trip_segments").find({ tripId: trip._id }, { sort: { startsAt: 1 } }).toArray()) as unknown as SegmentRow[];
    if (!segments.length) return {};
    const gps = segments.every((s) => s.gpsDistanceKm !== null && Number(s.gpsDistanceKm) > 0);
    const odometer = segments.every((s) => s.startOdometerKm !== null && s.endOdometerKm !== null && Number(s.endOdometerKm) >= Number(s.startOdometerKm));
    const sum = (f: (s: SegmentRow) => number) => (Math.round(segments.reduce((t, s) => t + f(s), 0) * 10) / 10).toFixed(1);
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

  private async lockVisible(actor: AuthContext, id: string): Promise<TripRow> {
    const filters: Filter<Doc>[] = [{ _id: id }, { deletedAt: null }];
    if (actor.scope === "self") filters.push(await this.selfFilter(actor));
    return found((await col("trips").findOne({ $and: filters })) as unknown as TripRow | null, "Trip");
  }

  /** Drivers see the trips they drive (or drove part of), for every vendor they drive for. */
  async selfFilter(actor: AuthContext): Promise<Filter<Doc>> {
    const mine = await myDriverIds(actor);
    if (!mine.length) return NOTHING;
    const drove = await col("trip_segments").distinct("tripId", { driverId: { $in: mine } });
    return { $or: [{ driverId: { $in: mine } }, { _id: { $in: drove } }] };
  }

  /** List items for trips (names, route ends, live progress). */
  private async enrich(rows: TripRow[]): Promise<TripListItem[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r._id);
    const pick = (f: (r: TripRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x))];
    const vendorRows = await col("vendors").find({ _id: { $in: pick((r) => r.vendorId) } }, { projection: { name: 1 } }).toArray();
    const customerRows = await col("customers").find({ _id: { $in: pick((r) => r.customerId) } }, { projection: { name: 1 } }).toArray();
    const vehicleRows = await col("vehicles").find({ _id: { $in: pick((r) => r.vehicleId) } }, { projection: { registrationNumber: 1 } }).toArray();
    const driverRows = await col("drivers").find({ _id: { $in: pick((r) => r.driverId) } }, { projection: { name: 1, phone: 1 } }).toArray();
    const stopRows = (await col("trip_stops")
      .find({ tripId: { $in: ids } }, { sort: { seq: 1 }, projection: { tripId: 1, seq: 1, kind: 1, name: 1, latitude: 1, longitude: 1, customerSiteId: 1, unloadStartedAt: 1, unloadFinishedAt: 1 } })
      .toArray()) as unknown as Pick<StopRow, "_id" | "tripId" | "seq" | "kind" | "name" | "latitude" | "longitude" | "customerSiteId" | "unloadStartedAt" | "unloadFinishedAt">[];
    // left join customer_sites for the city (address ->> 'city')
    const siteIds = [...new Set(stopRows.map((s) => s.customerSiteId).filter((x): x is string => !!x))];
    const siteRows = siteIds.length ? await col("customer_sites").find({ _id: { $in: siteIds } }, { projection: { address: 1 } }).toArray() : [];
    const cityOf = (siteId: string | null): string | null => {
      if (!siteId) return null;
      const city = (siteRows.find((s) => s._id === siteId)?.address as { city?: unknown } | null | undefined)?.city;
      return city == null ? null : String(city);
    };
    const segCounts = await col("trip_segments").aggregate<{ _id: string; n: number }>([{ $match: { tripId: { $in: ids } } }, { $group: { _id: "$tripId", n: { $sum: 1 } } }]);
    const runningVehicles = pick((r) => (r.status === "running" ? r.vehicleId : null));
    const states = runningVehicles.length
      ? await col("vehicle_states").find({ vehicleId: { $in: runningVehicles } }, { projection: { vehicleId: 1, latitude: 1, longitude: 1 } }).toArray()
      : [];
    const alertCounts = await col("alerts").aggregate<{ _id: string; n: number }>([
      { $match: { tripId: { $in: ids }, status: { $ne: "resolved" } } },
      { $group: { _id: "$tripId", n: { $sum: 1 } } },
    ]);
    const withLrCopy = await filesService.ownersWithFiles("trip", ids);
    const now = new Date();
    const today = (await tenantSettings()).today;
    const desk = requestContext.get()?.auth?.scope === "desk";
    return rows.map((t) => {
      const stops = stopRows.filter((s) => s.tripId === t._id).map((s) => ({ ...s, city: cityOf(s.customerSiteId) }));
      const origin = stops[0];
      const destination = stops[stops.length - 1];
      const vehicle = vehicleRows.find((v) => v._id === t.vehicleId);
      const driver = driverRows.find((d) => d._id === t.driverId);
      const customer = customerRows.find((c) => c._id === t.customerId);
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
          position: state ? { latitude: state.latitude as number, longitude: state.longitude as number } : null,
        },
        now,
      );
      const o = stopPoint(origin);
      const d = stopPoint(destination);
      const journey =
        t.status === "running" && t.startedAt && o && d
          ? buildJourney({
              tripId: t._id,
              origin: o,
              destination: d,
              startedAt: t.startedAt,
              expectedArrivalAt: t.expectedArrivalAt,
              originName: origin?.name,
              destinationName: destination?.name,
              gps: state ? [state.latitude as number, state.longitude as number] : null,
              measured: progress.etaAt && progress.averageKph && progress.remainingKm !== null ? { etaAt: progress.etaAt, averageKph: progress.averageKph, remainingKm: progress.remainingKm } : null,
              now,
            })
          : null;
      const place = (s: typeof origin) => ({ name: s?.name ?? "—", short: s ? shortPlaceName(s.name, s.city) : "—", latitude: s?.latitude ?? null, longitude: s?.longitude ?? null });
      const item: TripListItem = {
        id: t._id,
        code: t.code,
        lrNumber: t.lrNumber,
        hasLrCopy: withLrCopy.has(t._id),
        indentType: t.indentType === "additional" ? "additional" : "actual",
        thirdParty: t.thirdParty === true,
        status: t.status as TripListItem["status"],
        heldFromStatus: t.heldFromStatus as TripListItem["heldFromStatus"],
        vendor: { id: t.vendorId, name: (vendorRows.find((v) => v._id === t.vendorId)?.name as string | undefined) ?? "—" },
        customer: customer ? { id: String(customer._id), name: String(customer.name) } : null,
        vehicle: vehicle ? { id: String(vehicle._id), registrationNumber: String(vehicle.registrationNumber) } : null,
        driver: driver ? { id: String(driver._id), name: String(driver.name), phone: (driver.phone as string | null | undefined) ?? null } : null,
        origin: place(origin),
        destination: place(destination),
        stopCount: stops.length,
        plannedDepartureAt: t.plannedDepartureAt?.toISOString() ?? null,
        expectedArrivalAt: t.expectedArrivalAt?.toISOString() ?? null,
        startedAt: t.startedAt?.toISOString() ?? null,
        arrivedAt: t.arrivedAt?.toISOString() ?? null,
        unloadStartedAt: destination?.kind === "drop" ? (destination.unloadStartedAt?.toISOString() ?? null) : null,
        unloadFinishedAt: destination?.kind === "drop" ? (destination.unloadFinishedAt?.toISOString() ?? null) : null,
        completedAt: t.completedAt?.toISOString() ?? null,
        progressPct: progress.progressPct,
        etaAt: progress.etaAt?.toISOString() ?? null,
        remainingKm: progress.remainingKm,
        delayMinutes: progress.delayMinutes,
        journey,
        estimatedDistanceKm: t.estimatedDistanceKm,
        actualDistanceKm: t.actualDistanceKm,
        cargoDescription: t.cargoDescription,
        incomeAmount: t.incomeAmount,
        currency: t.currency,
        swapped: (segCounts.find((s) => s._id === t._id)?.n ?? 0) > 1,
        openAlerts: alertCounts.find((a) => a._id === t._id)?.n ?? 0,
        billing: billingView(t.billing, today),
        version: t.version,
      };
      return desk ? deskItem(item, deskBillingView(t.billing, today)) : item;
    });
  }
}

export const tripsService = new TripsService();

// ── helpers ─────────────────────────────────────────────────────────────────

/*
 * What a Trip Desk may see of a trip. The answer is built from these lists of allowed fields; a field
 * added to a trip later stays hidden from the desk until it is named here. Amounts are null.
 */
const DESK_ITEM_FIELDS = [
  "id", "code", "lrNumber", "hasLrCopy", "indentType", "thirdParty", "status", "heldFromStatus", "vendor", "customer", "vehicle", "driver", "origin", "destination",
  "stopCount", "plannedDepartureAt", "expectedArrivalAt", "startedAt", "arrivedAt", "unloadStartedAt", "unloadFinishedAt", "completedAt", "progressPct", "etaAt",
  "remainingKm", "delayMinutes", "journey", "estimatedDistanceKm", "actualDistanceKm", "cargoDescription", "currency", "swapped", "openAlerts", "version",
] as const;
const DESK_DETAIL_FIELDS = [
  ...DESK_ITEM_FIELDS, "branch", "customFields", "ewayBillNumber", "cargoWeightTonnes", "packages", "distanceSource", "startOdometerKm", "endOdometerKm", "closeReason",
  "notes", "stops", "segments", "events", "live", "createdAt", "updatedAt",
] as const;

function pickFields<T extends object>(source: T, keys: readonly string[]): Record<string, unknown> {
  const from = source as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => k in from).map((k) => [k, from[k]]));
}

// To a desk every trip is simply its client's: the 3PL mark is for SMS's own staff.
function deskItem(item: TripListItem, billing: TripListItem["billing"]): TripListItem {
  return { ...pickFields(item, DESK_ITEM_FIELDS), thirdParty: false, incomeAmount: null, billing } as unknown as TripListItem;
}

function deskDetail(detail: TripDetail): TripDetail {
  return { ...pickFields(detail, DESK_DETAIL_FIELDS), thirdParty: false, incomeAmount: null, rateType: null, rateAmount: null, billing: detail.billing } as unknown as TripDetail;
}

/** A trip a desk makes for a 3PL client is a 3PL trip: the server marks it, so staff find it under 3PL. */
function isExternalClient(actor: AuthContext, customerId: string | null | undefined): boolean {
  return !!customerId && !!actor.externalCustomerIds?.includes(customerId);
}

/** A Trip Desk may not send a rate or a 3PL mark, nor put a trip on a client it does not have. Nothing sent is echoed back. */
function assertDeskInput(actor: AuthContext, input: { rateType?: string | null; rateAmount?: string | null; thirdParty?: boolean; customerId?: string | null }, creating: boolean): void {
  // null counts too: on an edit it would wipe the stored rate.
  if (input.rateType !== undefined || input.rateAmount !== undefined) throw Errors.validation([{ path: "rateAmount", message: "Rates are not available to this login" }]);
  if (input.thirdParty === true) throw Errors.validation([{ path: "thirdParty", message: "3PL trips are not available to this login" }]);
  if (creating || input.customerId !== undefined) {
    if (!input.customerId || !actor.customerIds.includes(input.customerId)) throw Errors.validation([{ path: "customerId", message: "Choose one of your clients" }]);
  }
}

/** "Delayed", as in runningLateMinutes: on the road and past the planned arrival. */
function delayedFilter(now: Date = new Date()): Filter<Doc> {
  return { status: "running", expectedArrivalAt: { $lt: now } };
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

/** The trip occupies its vehicle and driver (the WHERE clause of the old trips_*_active_uq indexes). */
function isUnderway(t: Pick<TripRow, "status" | "heldFromStatus" | "deletedAt">): boolean {
  return !t.deletedAt && (UNDERWAY_STATUSES.includes(t.status) || (t.status === "on_hold" && UNDERWAY_STATUSES.includes(t.heldFromStatus ?? "")));
}

/** UPDATE trips SET … , version = version + 1, keeping the derived `underway` flag in step. */
async function setTrip(trip: TripRow, set: Partial<TripRow>): Promise<void> {
  const merged = { ...trip, ...set };
  await col("trips").updateOne({ _id: trip._id }, { $set: { ...set, underway: isUnderway(merged) }, $inc: bumpVersion });
}

/** The current row (SELECT … FOR UPDATE: inside tx(), a concurrent write to the trip aborts and retries). */
export async function lockTrip(id: string): Promise<TripRow> {
  return found((await col("trips").findOne({ _id: id, deletedAt: null })) as unknown as TripRow | null, "Trip");
}

/** trips_times_ck: the old CHECK constraint failed the statement (HTTP 500). */
function checkTimes(planned: Date | null, expected: Date | null): void {
  if (planned && expected && !(expected > planned)) throw Errors.validation([{ path: "expectedArrivalAt", message: "Arrival must be after departure" }]);
}

/** A vehicle segment cannot end before it starts. */
function checkSegmentRange(startsAt: Date, endsAt: Date): void {
  if (endsAt < startsAt) throw Errors.validation([{ path: "at", message: "This time is before the current vehicle's part of the trip started" }]);
}

function stopItem(s: StopRow) {
  return {
    id: s._id,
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
    unloadStartedAt: s.unloadStartedAt?.toISOString() ?? null,
    unloadFinishedAt: s.unloadFinishedAt?.toISOString() ?? null,
  };
}

async function assertVendorUsable(vendorId: string): Promise<void> {
  const vendor = await col("vendors").findOne({ _id: vendorId, deletedAt: null }, { projection: { status: 1 } });
  if (!vendor) throw Errors.validation([{ path: "vendorId", message: "Choose a vendor you have access to" }]);
  if (vendor.status !== "active") throw Errors.validation([{ path: "vendorId", message: "The vendor is inactive" }]);
}

async function assertCustomer(customerId: string): Promise<void> {
  const c = await col("customers").findOne({ _id: customerId, deletedAt: null }, { projection: { status: 1 } });
  if (!c) throw Errors.validation([{ path: "customerId", message: "Choose an existing customer" }]);
  if (c.status !== "active") throw Errors.validation([{ path: "customerId", message: "The customer is inactive" }]);
}

type ResolvedStop = TripStopInput & { latitude: number | null; longitude: number | null };

/** Fill stop names and coordinates from customer sites and geofences. */
async function resolveStops(stops: TripStopInput[]): Promise<ResolvedStop[]> {
  const siteIds = stops.map((s) => s.customerSiteId).filter((x): x is string => !!x);
  const fenceIds = stops.map((s) => s.geofenceId).filter((x): x is string => !!x);
  const sites = siteIds.length ? await col("customer_sites").find({ _id: { $in: siteIds }, deletedAt: null }).toArray() : [];
  const fences = fenceIds.length
    ? await col("geofences").find({ _id: { $in: fenceIds }, deletedAt: null }, { projection: { name: 1, centerLat: 1, centerLng: 1 } }).toArray()
    : [];
  return stops.map((s, i) => {
    const site = s.customerSiteId ? sites.find((x) => x._id === s.customerSiteId) : undefined;
    if (s.customerSiteId && !site) throw Errors.validation([{ path: `stops.${i}.customerSiteId`, message: "Choose an existing customer site" }]);
    const fence = s.geofenceId ? fences.find((x) => x._id === s.geofenceId) : undefined;
    if (s.geofenceId && !fence) throw Errors.validation([{ path: `stops.${i}.geofenceId`, message: "Choose an existing geofence" }]);
    const address = (site?.address as { line1?: string; city?: string } | null | undefined) ?? undefined;
    return {
      ...s,
      address: s.address ?? (address ? [address.line1, address.city].filter(Boolean).join(", ") || null : null),
      latitude: s.latitude ?? (site?.latitude as number | null | undefined) ?? (fence?.centerLat as number | undefined) ?? null,
      longitude: s.longitude ?? (site?.longitude as number | null | undefined) ?? (fence?.centerLng as number | undefined) ?? null,
    };
  });
}

const placeKey = (kind: string, name: string) => `${kind}:${name.trim().toLowerCase()}`;

/**
 * Stops are replaced as a set, so a client that sends only kind and name (the trips sheet) would
 * wipe the site, geofence and coordinates of a stop it did not change. A stop that names none of
 * them (fields absent, not null) takes them, and its address, radius and planned time, from the
 * current stop of the same kind and name. Explicit nulls still clear them.
 */
function keepPlaceDetails(incoming: TripStopInput[], current: StopRow[]): TripStopInput[] {
  const byPlace = new Map<string, StopRow>();
  for (const s of current) if (!byPlace.has(placeKey(s.kind, s.name))) byPlace.set(placeKey(s.kind, s.name), s);
  return incoming.map((s) => {
    if (s.customerSiteId !== undefined || s.geofenceId !== undefined || s.latitude !== undefined || s.longitude !== undefined) return s;
    const old = byPlace.get(placeKey(s.kind, s.name));
    if (!old) return s;
    return {
      ...s,
      customerSiteId: old.customerSiteId,
      geofenceId: old.geofenceId,
      latitude: old.latitude,
      longitude: old.longitude,
      address: s.address !== undefined ? s.address : old.address,
      radiusM: s.radiusM ?? old.radiusM,
      plannedAt: s.plannedAt !== undefined ? s.plannedAt : (old.plannedAt?.toISOString() ?? null),
    };
  });
}

/** The first and last stop names, kept on the trip for the route filter (the same ends `routeEnds` reads). */
function stopEnds(stops: { name: string }[]): Pick<TripRow, "originName" | "destinationName"> {
  return { originName: stops[0]?.name ?? null, destinationName: stops[stops.length - 1]?.name ?? null };
}

async function insertStops(tenantId: string, vendorId: string, tripId: string, stops: ResolvedStop[]): Promise<void> {
  await col("trip_stops").insertMany(
    stops.map((s, seq) => {
      const id = uuidv7();
      return {
        _id: id,
        id,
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
        arrivedAt: null,
        departedAt: null,
        arrivalSource: null,
      };
    }),
  );
}

/** Road distance estimate from the stop coordinates (straight lines × road factor). */
function estimateDistance(stops: ResolvedStop[]): string | null {
  const points = stops.filter((s) => s.latitude !== null && s.longitude !== null).map((s) => ({ lat: s.latitude!, lng: s.longitude! }));
  if (points.length < 2 || points.length < stops.length) return null;
  return (Math.round(pathLengthKm(points) * ROAD_FACTOR * 10) / 10).toFixed(1);
}

interface VehicleDoc {
  _id: string;
  vendorId: string;
  registrationNumber: string;
  lifecycleStatus: string;
  operationalStatus: string;
}

async function usableVehicle(vehicleId: string, vendorId: string | null): Promise<VehicleDoc> {
  const v = (await col("vehicles").findOne({ _id: vehicleId, deletedAt: null })) as unknown as VehicleDoc | null;
  if (!v) throw Errors.validation([{ path: "vehicleId", message: "Choose a vehicle you have access to" }]);
  if (vendorId && v.vendorId !== vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle must belong to the trip's vendor" }]);
  if (v.lifecycleStatus !== "active") throw Errors.validation([{ path: "vehicleId", message: `${v.registrationNumber} is not active` }]);
  if (v.operationalStatus === "maintenance") throw Errors.validation([{ path: "vehicleId", message: `${v.registrationNumber} is in maintenance` }]);
  return v;
}

async function currentDriverOf(vehicleId: string): Promise<string | null> {
  const a = await col("vehicle_driver_assignments").findOne({ vehicleId, endsAt: null }, { projection: { driverId: 1 } });
  return (a?.driverId as string | undefined) ?? null;
}

interface DriverDoc {
  _id: string;
  vendorId: string;
  name: string;
  status: string;
  licenseExpiry: string;
}

async function usableDriver(driverId: string | null, vendorId: string, at: Date): Promise<DriverDoc> {
  if (!driverId) throw Errors.validation([{ path: "driverId", message: "The vehicle has no driver: choose one" }]);
  const d = (await col("drivers").findOne({ _id: driverId, deletedAt: null })) as unknown as DriverDoc | null;
  if (!d) throw Errors.validation([{ path: "driverId", message: "Choose a driver you have access to" }]);
  if (d.vendorId !== vendorId) throw Errors.validation([{ path: "driverId", message: "The driver must belong to the trip's vendor" }]);
  if (d.status !== "active") throw Errors.validation([{ path: "driverId", message: `${d.name} is not active` }]);
  if (d.licenseExpiry < dayOf(at, (await tenantSettings()).timezone)) throw Errors.validation([{ path: "driverId", message: `${d.name}'s licence expires before the trip (${d.licenseExpiry})` }]);
  return d;
}

/** Assigned, or on the road (also while on hold): the truck or driver is taken. */
const BUSY: Filter<Doc> = {
  $or: [
    { status: { $in: ["assigned", ...UNDERWAY_STATUSES] } },
    { status: "on_hold", heldFromStatus: { $in: ["assigned", ...UNDERWAY_STATUSES] } },
  ],
};

/** Reads every trip of the tenant, not only the caller's rows: a trip hidden from a Trip Desk still blocks the truck. */
function otherBusyTrip(field: "vehicleId" | "driverId", id: string, tripId: string) {
  const tenantId = requestContext.get()?.auth?.tenantId;
  return sys("trips").findOne({ $and: [{ tenantId, [field]: id, _id: { $ne: tripId }, deletedAt: null }, BUSY] }, { projection: { code: 1 } });
}

const isDesk = () => requestContext.get()?.auth?.scope === "desk";

async function assertVehicleFree(vehicleId: string, tripId: string, reg: string, style: "assign" | "claim" = "claim"): Promise<void> {
  const other = await otherBusyTrip("vehicleId", vehicleId, tripId);
  if (!other) return;
  if (isDesk()) throw Errors.conflict(`${reg} is busy on another trip`);
  throw Errors.conflict(style === "assign" ? `${reg} already has trip ${other.code}. Finish or cancel it first.` : `${reg} is already on trip ${other.code}.`);
}

async function assertDriverFree(driverId: string, tripId: string): Promise<void> {
  const other = await otherBusyTrip("driverId", driverId, tripId);
  if (!other) return;
  throw Errors.conflict(isDesk() ? "The driver is busy on another trip" : `The driver is already on trip ${other.code}.`);
}

/** Odometer and fuel level now: from GPS when it reports them, otherwise the vehicle record. */
async function vehicleReading(vehicleId: string): Promise<{ odometerKm: string | null; fuelPct: number | null }> {
  const state = await col("vehicle_states").findOne({ vehicleId }, { projection: { odometerKm: 1, fuelLevelPct: 1 } });
  const fuelPct = (state?.fuelLevelPct as number | null | undefined) ?? null;
  if (state?.odometerKm) return { odometerKm: state.odometerKm as string, fuelPct };
  const v = await col("vehicles").findOne({ _id: vehicleId }, { projection: { odometerKm: 1 } });
  return { odometerKm: (v?.odometerKm as string | null | undefined) ?? null, fuelPct };
}

async function idleStatusOf(vehicleId: string): Promise<"assigned" | "available"> {
  return (await currentDriverOf(vehicleId)) ? "assigned" : "available";
}

async function setOperational(vehicleId: string, status: "on_trip"): Promise<void> {
  await col("vehicles").updateOne({ _id: vehicleId }, { $set: { operationalStatus: status }, $inc: bumpVersion });
}

/** After a trip: back to "assigned" (has a driver) or "available", unless sent to maintenance meanwhile. */
async function releaseVehicle(vehicleId: string): Promise<void> {
  await col("vehicles").updateOne({ _id: vehicleId, operationalStatus: "on_trip" }, { $set: { operationalStatus: await idleStatusOf(vehicleId) }, $inc: bumpVersion });
}
