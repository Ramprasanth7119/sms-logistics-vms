import "server-only";
import {
  type AttentionItem,
  BOARD_STATUSES,
  type BoardLoadRequest,
  type BoardPositionRequest,
  type BoardQuery,
  type BoardResponse,
  type BoardRow,
  type BoardStatus,
  type OperationsOverview,
  type TripDetail,
} from "@vms/contracts";
import { allowedTripActions, decOut, DEFAULT_TIME_ZONE, fixed, monthIn, sumDecimals, todayIST, type TripStatus, zonedMidnight } from "@vms/domain";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { type Doc, col, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, found } from "../../core/query";
import { ratesService } from "../rates/rates.service";
import { buildJourney, stopPoint } from "../trips/route-estimate";
import { filesService } from "../files/files.service";
import { tripsService } from "../trips/trips.service";

/**
 * The daily board (replaces the AppSheet "MRF Tracking" sheet): one row per active vehicle with
 * its driver, current trip and where it is in the day. Nothing is stored for the board itself —
 * the status is derived from the vehicle, its driver assignment and its trip, so it always agrees
 * with Vehicles and Trips. Fleets are small (tens to a few hundred vehicles), so the board is one
 * response built from six indexed queries; the client filters it instantly.
 */

const UNDERWAY: TripStatus[] = ["dispatched", "running", "arrived"];
/** Lifecycle actions the board offers, in the order a load moves through them. */
const BOARD_ACTIONS = ["dispatch", "start", "arrive", "complete", "unassign", "cancel"];
/** Upper bound for one board response (a fleet is tens to a few hundred vehicles). */
const MAX_VEHICLES = 2000;

interface VehicleDoc extends Doc {
  registrationNumber: string;
  vendorId: string;
  ownership: string;
  operationalStatus: string;
  odometerKm: string | null;
  odometerUpdatedAt: Date | null;
  currentLocation?: string | null;
  currentLocationAt?: Date | null;
  version: number;
}
interface TripDoc extends Doc {
  code: string;
  status: TripStatus;
  heldFromStatus: TripStatus | null;
  vehicleId: string | null;
  driverId: string | null;
  customerId: string | null;
  lrNumber: string | null;
  plannedDepartureAt: Date | null;
  expectedArrivalAt?: Date | null;
  dispatchedAt: Date | null;
  startedAt: Date | null;
  arrivedAt: Date | null;
  startOdometerKm: string | null;
  incomeAmount: string | null;
  version: number;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const toNumber = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));
const monthStart = () => `${monthIn(DEFAULT_TIME_ZONE)}-01`;

/** Where the vehicle is in the day; the trip wins over the driver check (a loaded truck has its driver on the trip). */
export function boardStatus(vehicle: { operationalStatus: string }, trip: { status: TripStatus; heldFromStatus: TripStatus | null } | null, hasDriver: boolean): BoardStatus {
  if (vehicle.operationalStatus === "maintenance") return "maintenance";
  const s = trip ? (trip.status === "on_hold" ? (trip.heldFromStatus ?? "assigned") : trip.status) : null;
  if (s === "running") return "in_transit";
  if (s === "arrived") return "waiting_unloading";
  if (s === "dispatched" || s === "assigned") return "waiting_loading";
  return hasDriver ? "available" : "no_driver";
}

export class BoardService {
  /** Automatic location progress for a moving truck (GPS-free: time and distance along the route). */
  private journeyOf(t: TripDoc, stops: { name: string; latitude: number | null; longitude: number | null }[]) {
    if (t.status !== "running" || !t.startedAt || stops.length < 2) return null;
    const o = stopPoint(stops[0]);
    const d = stopPoint(stops[stops.length - 1]);
    if (!o || !d) return null;
    return buildJourney({ tripId: t._id, origin: o, destination: d, startedAt: t.startedAt, expectedArrivalAt: t.expectedArrivalAt ?? null, originName: stops[0]!.name, destinationName: stops[stops.length - 1]!.name, gps: null });
  }

  /** `vehicleIds` (internal): just these vehicles, whatever their lifecycle (Vehicle 360). */
  async board(query: BoardQuery & { vehicleIds?: string[] }): Promise<BoardResponse> {
    const found = await col<VehicleDoc>("vehicles")
      .find(
        query.vehicleIds
          ? { deletedAt: null, _id: { $in: query.vehicleIds } }
          : { deletedAt: null, lifecycleStatus: "active", ...(query.vendorId ? { vendorId: query.vendorId } : {}) },
        { sort: { registrationNumber: 1 }, limit: MAX_VEHICLES + 1 },
      )
      .toArray();
    const truncated = found.length > MAX_VEHICLES;
    const vehicles = truncated ? found.slice(0, MAX_VEHICLES) : found;
    const vehicleIds = vehicles.map((v) => v._id);
    const [vendors, assignments, trips] = await Promise.all([
      col("vendors").find({}, { projection: { name: 1 } }).toArray(),
      col("vehicle_driver_assignments").find({ vehicleId: { $in: vehicleIds }, endsAt: null }, { projection: { vehicleId: 1, driverId: 1 } }).toArray(),
      col<TripDoc>("trips")
        .find({ vehicleId: { $in: vehicleIds }, deletedAt: null, status: { $in: ["assigned", "dispatched", "running", "arrived", "on_hold"] } }, { sort: { plannedDepartureAt: 1 } })
        .toArray(),
    ]);

    // Current trip per vehicle: the one under way, else the earliest planned load.
    const tripByVehicle = new Map<string, TripDoc>();
    for (const t of trips) {
      if (!t.vehicleId) continue;
      const effective = t.status === "on_hold" ? t.heldFromStatus : t.status;
      const current = tripByVehicle.get(t.vehicleId);
      const underway = UNDERWAY.includes(effective as TripStatus);
      const currentUnderway = current && UNDERWAY.includes((current.status === "on_hold" ? current.heldFromStatus : current.status) as TripStatus);
      if (!current || (underway && !currentUnderway)) tripByVehicle.set(t.vehicleId, t);
    }
    const currentTrips = [...tripByVehicle.values()];
    const driverIds = [...new Set([...assignments.map((a) => a.driverId as string), ...currentTrips.map((t) => t.driverId).filter((d): d is string => !!d)])];
    const [drivers, stops, customers, advances, withLrCopy] = await Promise.all([
      col("drivers").find({ _id: { $in: driverIds } }, { projection: { name: 1, phone: 1 } }).toArray(),
      col("trip_stops").find({ tripId: { $in: currentTrips.map((t) => t._id) } }, { projection: { tripId: 1, seq: 1, name: 1, latitude: 1, longitude: 1 }, sort: { seq: 1 } }).toArray(),
      col("customers").find({ _id: { $in: [...new Set(currentTrips.map((t) => t.customerId).filter((c): c is string => !!c))] } }, { projection: { name: 1 } }).toArray(),
      // this month's advances per driver: paid, and requested but not paid yet (rejected / cancelled left out)
      col("driver_advances")
        .aggregate<{ _id: { driverId: string; status: string }; total: unknown; n: number }>([
          // Paid this month (by the day it was paid), or requested this month and not paid yet.
          { $match: { driverId: { $in: driverIds }, $or: [{ status: "paid", paidOn: { $gte: monthStart() } }, { status: "requested", requestDate: { $gte: monthStart() } }], deletedAt: null } },
          { $group: { _id: { driverId: "$driverId", status: "$status" }, total: { $sum: { $toDecimal: "$amount" } }, n: { $sum: 1 } } },
        ]),
      filesService.ownersWithFiles(
        "trip",
        currentTrips.map((t) => t._id),
      ),
    ]);
    const vendorName = new Map(vendors.map((v) => [v._id, v.name as string]));
    const driverById = new Map(drivers.map((d) => [d._id, { id: d._id, name: d.name as string, phone: d.phone as string }]));
    const assignedDriver = new Map(assignments.map((a) => [a.vehicleId as string, a.driverId as string]));
    const customerName = new Map(customers.map((c) => [c._id, c.name as string]));
    const advancesByDriver = new Map<string, { paid: number; paidCount: number; pending: number; pendingCount: number }>();
    for (const a of advances) {
      const cur = advancesByDriver.get(a._id.driverId) ?? { paid: 0, paidCount: 0, pending: 0, pendingCount: 0 };
      if (a._id.status === "paid") Object.assign(cur, { paid: Number(decOut(a.total)), paidCount: a.n });
      else Object.assign(cur, { pending: Number(decOut(a.total)), pendingCount: a.n });
      advancesByDriver.set(a._id.driverId, cur);
    }
    const stopsByTrip = new Map<string, { seq: number; name: string; latitude: number | null; longitude: number | null }[]>();
    for (const s of stops) {
      const list = stopsByTrip.get(s.tripId as string) ?? [];
      list.push({ seq: s.seq as number, name: s.name as string, latitude: (s.latitude as number | null | undefined) ?? null, longitude: (s.longitude as number | null | undefined) ?? null });
      stopsByTrip.set(s.tripId as string, list);
    }

    let rows: BoardRow[] = vehicles.map((v) => {
      const t = tripByVehicle.get(v._id) ?? null;
      const driverId = (t?.driverId ?? null) || assignedDriver.get(v._id) || null;
      const driver = driverId ? (driverById.get(driverId) ?? null) : null;
      const tripStops = t ? (stopsByTrip.get(t._id) ?? []) : [];
      return {
        vehicleId: v._id,
        registrationNumber: v.registrationNumber,
        vehicleVersion: v.version,
        vendorId: v.vendorId,
        vendorName: vendorName.get(v.vendorId) ?? "—",
        ownership: v.ownership,
        operationalStatus: v.operationalStatus,
        status: boardStatus(v, t, !!driver),
        driver,
        trip: t
          ? {
              id: t._id,
              code: t.code,
              status: t.status,
              version: t.version,
              lrNumber: t.lrNumber,
              hasLrCopy: withLrCopy.has(t._id),
              customerName: t.customerId ? (customerName.get(t.customerId) ?? null) : null,
              origin: tripStops[0]?.name ?? null,
              destination: tripStops.length > 1 ? tripStops[tripStops.length - 1]!.name : null,
              loadingAt: iso(t.dispatchedAt ?? t.plannedDepartureAt),
              startedAt: iso(t.startedAt),
              reachedAt: iso(t.arrivedAt),
              startOdometerKm: toNumber(t.startOdometerKm),
              incomeAmount: t.incomeAmount,
              nextActions: allowedTripActions(t.status).filter((a) => BOARD_ACTIONS.includes(a)),
              expectedArrivalAt: iso(t.expectedArrivalAt),
              journey: this.journeyOf(t, tripStops),
            }
          : null,
        location: v.currentLocation ?? null,
        locationAt: iso(v.currentLocationAt),
        odometerKm: toNumber(v.odometerKm),
        odometerUpdatedAt: iso(v.odometerUpdatedAt),
        advancesThisMonth: ((driverId && advancesByDriver.get(driverId)?.paid) || 0).toFixed(2),
        advancesPending: ((driverId && advancesByDriver.get(driverId)?.pending) || 0).toFixed(2),
        advancesPendingCount: (driverId && advancesByDriver.get(driverId)?.pendingCount) || 0,
        advancesPaidCount: (driverId && advancesByDriver.get(driverId)?.paidCount) || 0,
      };
    });

    if (query.search) {
      const q = query.search.toLowerCase().replace(/\s+/g, "");
      rows = rows.filter((r) =>
        [r.registrationNumber, r.driver?.name, r.driver?.phone, r.trip?.code, r.trip?.lrNumber, r.trip?.origin, r.trip?.destination, r.trip?.customerName, r.location, r.vendorName]
          .filter(Boolean)
          .some((f) => f!.toLowerCase().replace(/\s+/g, "").includes(q)),
      );
    }
    const counts = Object.fromEntries(BOARD_STATUSES.map((s) => [s, 0])) as Record<BoardStatus, number>;
    for (const r of rows) counts[r.status]++;
    const total = rows.length;
    if (query.status) rows = rows.filter((r) => r.status === query.status);
    return { rows, counts, total, ...(truncated ? { truncated } : {}), generatedAt: new Date().toISOString() };
  }

  /**
   * Dashboard: the board's counts, today's movements, advances waiting for accounts, and a short
   * list of things that need someone (each with the page that resolves it).
   */
  async overview(actor: AuthContext, vendorId?: string): Promise<OperationsOverview> {
    const today = todayIST();
    const dayStart = zonedMidnight(today, DEFAULT_TIME_ZONE);
    const now = Date.now();
    const hours = (iso: string | null) => (iso ? (now - Date.parse(iso)) / 3_600_000 : 0);
    const scope = vendorId ? { vendorId } : {};
    const canAdvances = actor.permissions.has("advance.read" as never);

    const [board, moves, pendingLoads, advanceRows, placeholderLicences, freightCheck] = await Promise.all([
      this.board({ vendorId }),
      col("trips")
        .aggregate<{ _id: null; loaded: number; started: number; reached: number; completed: number; freight: unknown }>([
          { $match: { deletedAt: null, ...scope, $or: [{ dispatchedAt: { $gte: dayStart } }, { startedAt: { $gte: dayStart } }, { arrivedAt: { $gte: dayStart } }, { completedAt: { $gte: dayStart } }] } },
          {
            $group: {
              _id: null,
              loaded: { $sum: { $cond: [{ $gte: ["$dispatchedAt", dayStart] }, 1, 0] } },
              started: { $sum: { $cond: [{ $gte: ["$startedAt", dayStart] }, 1, 0] } },
              reached: { $sum: { $cond: [{ $gte: ["$arrivedAt", dayStart] }, 1, 0] } },
              completed: { $sum: { $cond: [{ $and: [{ $gte: ["$completedAt", dayStart] }, { $eq: ["$status", "completed"] }] }, 1, 0] } },
              freight: { $sum: { $cond: [{ $and: [{ $gte: ["$completedAt", dayStart] }, { $eq: ["$status", "completed"] }] }, { $toDecimal: { $ifNull: ["$incomeAmount", "0"] } }, 0] } },
            },
          },
        ]),
      col("trips").countDocuments({ deletedAt: null, ...scope, status: "scheduled", vehicleId: null, plannedDepartureAt: { $lt: new Date(dayStart.getTime() + 86_400_000) } }),
      canAdvances
        ? col("driver_advances").find({ deletedAt: null, ...scope, $or: [{ status: "requested" }, { status: "paid", paidOn: today }] }, { projection: { status: 1, amount: 1, requestedAt: 1 } }).toArray()
        : Promise.resolve([]),
      col("drivers").countDocuments({ deletedAt: null, status: "active", ...scope, licenseNumber: { $regex: "^PENDING-" } }),
      // Freight check only once a rate card exists (otherwise every trip would be "no rate").
      col("lane_rates")
        .countDocuments({ deletedAt: null })
        .then((n) => (n ? ratesService.check(today.slice(0, 7)) : null)),
    ]);

    const m = moves[0];
    const requested = advanceRows.filter((a) => a.status === "requested");
    const paidToday = advanceRows.filter((a) => a.status === "paid");
    const sum = (rows: typeof advanceRows) => fixed(sumDecimals(rows.map((a) => a.amount as string)), 2);

    const attention: AttentionItem[] = [];
    const add = (item: AttentionItem) => item.count > 0 && attention.push(item);
    const rows = board.rows;
    const unloadingLong = rows.filter((r) => r.status === "waiting_unloading" && hours(r.trip?.reachedAt ?? null) > 12);
    add({ key: "unloading", severity: "warning", count: unloadingLong.length, title: `${unloadingLong.length} waiting to unload for over 12 h`, detail: unloadingLong.slice(0, 4).map((r) => r.registrationNumber).join(", "), href: "/board?status=waiting_unloading" });
    const transitLong = rows.filter((r) => r.status === "in_transit" && hours(r.trip?.startedAt ?? null) > 72);
    add({ key: "transit", severity: "warning", count: transitLong.length, title: `${transitLong.length} in transit for over 3 days`, detail: "Check whether they reached and mark them on the board.", href: "/board?status=in_transit" });
    const loadingLong = rows.filter((r) => r.status === "waiting_loading" && hours(r.trip?.loadingAt ?? null) > 24);
    add({ key: "loading", severity: "info", count: loadingLong.length, title: `${loadingLong.length} placed for loading over a day ago`, detail: "Start the trip once the truck leaves the plant.", href: "/board?status=waiting_loading" });
    add({ key: "no_driver", severity: "warning", count: board.counts.no_driver, title: `${board.counts.no_driver} truck${board.counts.no_driver === 1 ? "" : "s"} without a driver`, detail: "Assign a driver from the board.", href: "/board?status=no_driver" });
    add({ key: "pending_loads", severity: "warning", count: pendingLoads, title: `${pendingLoads} indent${pendingLoads === 1 ? "" : "s"} still need a vehicle`, detail: "Placed loads are waiting for a truck.", href: "/trips?view=upcoming" });
    const oldRequests = requested.filter((a) => now - (a.requestedAt as Date).getTime() > 24 * 3_600_000);
    add({ key: "advances_old", severity: "critical", count: oldRequests.length, title: `${oldRequests.length} advance request${oldRequests.length === 1 ? "" : "s"} unpaid for over a day`, detail: "Drivers may be waiting for this money.", href: "/advances" });
    const mismatched = freightCheck?.items.filter((i) => i.issue !== "no_rate").length ?? 0;
    add({ key: "freight", severity: "warning", count: mismatched, title: `${mismatched} trip${mismatched === 1 ? "" : "s"} this month differ from the rate card`, detail: "Freight above or below the agreed lane rate, or missing.", href: "/rates?tab=check" });
    add({ key: "licences", severity: "info", count: placeholderLicences, title: `${placeholderLicences} driver${placeholderLicences === 1 ? "" : "s"} without a licence number`, detail: "Imported from the sheets without licence details — add them for expiry reminders.", href: "/drivers" });
    const order = { critical: 0, warning: 1, info: 2 };
    attention.sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);

    return {
      vendorId: vendorId ?? null,
      board: { counts: board.counts, total: board.total },
      today: { date: today, loaded: m?.loaded ?? 0, started: m?.started ?? 0, reached: m?.reached ?? 0, completed: m?.completed ?? 0, freight: decOut(m?.freight) },
      pendingLoads,
      advances: canAdvances ? { toPay: requested.length, toPayAmount: sum(requested), paidToday: paidToday.length, paidTodayAmount: sum(paidToday) } : null,
      attention,
    };
  }

  /** Reported location and/or KM reading of a vehicle (until GPS reports them). */
  async position(actor: AuthContext, vehicleId: string, input: BoardPositionRequest): Promise<{ vehicleId: string; version: number }> {
    let version = 0;
    await tx(async () => {
      const v = found(await col<VehicleDoc>("vehicles").findOne({ _id: vehicleId, deletedAt: null }), "Vehicle");
      assertVersion(v, input.version);
      const now = new Date();
      const set: Record<string, unknown> = { updatedBy: actor.userId };
      if (input.location !== undefined) Object.assign(set, { currentLocation: input.location, currentLocationAt: now });
      if (input.odometerKm !== undefined) {
        const last = toNumber(v.odometerKm);
        if (last !== null && input.odometerKm < last) {
          throw Errors.validation([{ path: "odometerKm", message: `The last reading was ${last.toLocaleString("en-IN")} km; a new reading cannot be lower.` }]);
        }
        Object.assign(set, { odometerKm: input.odometerKm.toFixed(1), odometerUpdatedAt: now });
      }
      await col("vehicles").updateOne({ _id: vehicleId }, { $set: set, $inc: bumpVersion });
      await auditService.record({
        action: "vehicle.position_reported",
        entityType: "vehicle",
        entityId: vehicleId,
        before: { location: v.currentLocation ?? null, odometerKm: v.odometerKm },
        after: { location: input.location, odometerKm: input.odometerKm },
      });
      version = v.version + 1;
    });
    return { vehicleId, version };
  }

  /** Load a free vehicle: a trip from origin to destination with the vehicle's current driver (the default). */
  async load(actor: AuthContext, input: BoardLoadRequest): Promise<TripDetail> {
    // Check, create and start in one transaction: a start refused by a rule (licence expired)
    // leaves no trip behind, and two loads of one truck cannot both succeed.
    return tx(() => this.loadTx(actor, input));
  }

  private async loadTx(actor: AuthContext, input: BoardLoadRequest): Promise<TripDetail> {
    const vehicle = found(await col<VehicleDoc>("vehicles").findOne({ _id: input.vehicleId, deletedAt: null }), "Vehicle");
    const busy = await col("trips").findOne({ vehicleId: input.vehicleId, deletedAt: null, status: { $in: ["assigned", "dispatched", "running", "arrived"] } }, { projection: { code: 1 } });
    if (busy) throw Errors.conflict(`${vehicle.registrationNumber} already has trip ${busy.code as string}. Finish or cancel it first.`);
    const plannedAt = input.loadingDate ? new Date(`${input.loadingDate}T08:00:00+05:30`) : new Date();
    // No freight given: the agreed rate for the lane (rate card), as in the client's freight framework.
    const freight =
      input.freightAmount ??
      (await ratesService.lookup({ origin: input.origin, destination: input.destination, customerId: input.customerId, on: (input.loadingDate ?? todayIST()) }).then((r) => (r ? Number(r.freight) : undefined)));
    const trip = await tripsService.create(actor, {
      vendorId: vehicle.vendorId,
      customerId: input.customerId ?? null,
      lrNumber: input.lrNumber ?? null,
      plannedDepartureAt: plannedAt.toISOString(),
      stops: [
        { kind: "pickup", name: input.origin, ...placeRef(input.originRef) },
        { kind: "drop", name: input.destination, ...placeRef(input.destinationRef) },
      ],
      customFields: input.customFields,
      indentType: input.indentType,
      thirdParty: input.thirdParty,
      // A rate of 0 is a real rate; only "no rate found" leaves the trip without one.
      rateType: freight !== undefined ? "fixed" : null,
      rateAmount: freight !== undefined ? fixed(String(freight), 2) : null,
      vehicleId: input.vehicleId,
      driverId: input.driverId ?? null,
    });
    if (!input.start) return trip;
    return tripsService.act(actor, trip.id, "start", { version: trip.version });
  }
}

export const boardService = new BoardService();

/** A place picked from the list by reference: the stop takes the site's or geofence's position. */
function placeRef(ref: string | undefined): { customerSiteId?: string; geofenceId?: string } {
  if (ref?.startsWith("site:")) return { customerSiteId: ref.slice(5) };
  if (ref?.startsWith("fence:")) return { geofenceId: ref.slice(6) };
  return {};
}
