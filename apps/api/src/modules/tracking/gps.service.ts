import { Injectable } from "@nestjs/common";
import type { GpsAccountItem, GpsAccountSecret, GpsHealth, GpsProvider, LiveResponse, TrackResponse, VehicleLive } from "@vms/contracts";
import {
  deviceAssignments,
  drivers,
  geofences,
  gpsAccounts,
  telemetryPoints,
  type Transaction,
  tripStops,
  trips,
  vehicleDriverAssignments,
  vehicleStates,
  vehicles,
  vendors,
} from "@vms/db";
import { drivenDistanceKm, type TripStatus, uuidv7, vehicleDisplayStatus, type VehicleLifecycle, type VehicleOperational } from "@vms/domain";
import { and, asc, eq, gte, inArray, isNull, lte, ne, notExists, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { randomToken, sha256Hex } from "../../common/crypto";
import { Errors } from "../../common/errors";
import { assertVersion, bumpVersion, found, inOrder } from "../../common/query";
import { trackingSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { tripProgress } from "../trips/trip-progress";

const NONE = "00000000-0000-0000-0000-000000000000";
const UNDERWAY = ["dispatched", "running", "arrived", "on_hold"];

function accountItem(a: typeof gpsAccounts.$inferSelect): GpsAccountItem {
  return {
    id: a.id,
    provider: a.provider as GpsProvider,
    name: a.name,
    tokenHint: a.tokenHint,
    status: a.status as "active" | "disabled",
    lastSeenAt: a.lastSeenAt?.toISOString() ?? null,
    lastError: a.lastError,
    lastErrorAt: a.lastErrorAt?.toISOString() ?? null,
    pointsReceived: a.pointsReceived,
    webhookPath: `/gps/providers/${a.provider}/webhook`,
    version: a.version,
  };
}

/** Live positions, GPS history and health, and provider accounts. */
@Injectable()
export class GpsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  // ── live ──

  live(): Promise<LiveResponse> {
    return this.db.tx(async (tx) => {
      const settings = await trackingSettings(tx);
      const items = await this.liveItems(tx);
      const [awaiting] = await tx
        .select({ n: sql<number>`count(distinct ${deviceAssignments.vehicleId})::int` })
        .from(deviceAssignments)
        .innerJoin(vehicles, eq(vehicles.id, deviceAssignments.vehicleId))
        .where(
          and(
            eq(deviceAssignments.deviceKind, "gps"),
            isNull(deviceAssignments.endsAt),
            isNull(vehicles.deletedAt),
            eq(vehicles.lifecycleStatus, "active"),
            notExists(tx.select({ one: sql`1` }).from(vehicleStates).where(eq(vehicleStates.vehicleId, deviceAssignments.vehicleId))),
          ),
        );
      return { items, awaitingFirstPosition: awaiting?.n ?? 0, overspeedKph: settings.overspeedKph, serverTime: new Date().toISOString() };
    });
  }

  current(vehicleId: string): Promise<VehicleLive> {
    return this.db.tx(async (tx) => {
      const [item] = await this.liveItems(tx, [vehicleId]);
      if (item) return item;
      found((await tx.select({ id: vehicles.id }).from(vehicles).where(and(eq(vehicles.id, vehicleId), isNull(vehicles.deletedAt))))[0], "Vehicle");
      throw Errors.notFound("GPS position for this vehicle");
    });
  }

  /** Live view of vehicles with a known position (all visible ones, or the given ids). */
  async liveItems(tx: Transaction, vehicleIds?: string[]): Promise<VehicleLive[]> {
    const settings = await trackingSettings(tx);
    const rows = await tx
      .select({ s: vehicleStates, v: vehicles, vendorName: vendors.name })
      .from(vehicleStates)
      .innerJoin(vehicles, eq(vehicles.id, vehicleStates.vehicleId))
      .innerJoin(vendors, eq(vendors.id, vehicles.vendorId))
      .where(and(isNull(vehicles.deletedAt), ne(vehicles.lifecycleStatus, "archived"), vehicleIds ? inArray(vehicleStates.vehicleId, vehicleIds.length ? vehicleIds : [NONE]) : sql`true`))
      .orderBy(asc(vehicles.registrationNumber));
    if (!rows.length) return [];
    const ids = rows.map((r) => r.v.id);
    const [driverRows, tripRows, fenceRows] = await inOrder([
      tx
        .select({ vehicleId: vehicleDriverAssignments.vehicleId, id: drivers.id, name: drivers.name, phone: drivers.phone })
        .from(vehicleDriverAssignments)
        .innerJoin(drivers, eq(drivers.id, vehicleDriverAssignments.driverId))
        .where(and(inArray(vehicleDriverAssignments.vehicleId, ids), isNull(vehicleDriverAssignments.endsAt))),
      tx
        .select()
        .from(trips)
        .where(and(inArray(trips.vehicleId, ids), inArray(trips.status, UNDERWAY), isNull(trips.deletedAt))),
      tx
        .select({ id: geofences.id, name: geofences.name })
        .from(geofences)
        .where(inArray(geofences.id, [...new Set(rows.flatMap((r) => Object.keys((r.s.insideGeofences as object) ?? {})))].concat(NONE))),
    ]);
    const stopRows = tripRows.length
      ? await tx
          .select({ tripId: tripStops.tripId, seq: tripStops.seq, name: tripStops.name, latitude: tripStops.latitude, longitude: tripStops.longitude })
          .from(tripStops)
          .where(inArray(tripStops.tripId, tripRows.map((t) => t.id)))
          .orderBy(asc(tripStops.seq))
      : [];
    const now = new Date();
    return rows.map(({ s, v, vendorName }) => {
      const driver = driverRows.find((d) => d.vehicleId === v.id);
      const trip = tripRows.find((t) => t.vehicleId === v.id);
      const stops = trip ? stopRows.filter((x) => x.tripId === trip.id) : [];
      const progress = trip
        ? tripProgress(
            {
              status: trip.status as TripStatus,
              plannedDepartureAt: trip.plannedDepartureAt,
              expectedArrivalAt: trip.expectedArrivalAt,
              startedAt: trip.startedAt,
              arrivedAt: trip.arrivedAt,
              origin: stops[0],
              destination: stops[stops.length - 1],
              position: s,
            },
            now,
          )
        : null;
      const inside = Object.keys((s.insideGeofences as object) ?? {});
      return {
        vehicleId: v.id,
        registrationNumber: v.registrationNumber,
        vehicleType: v.vehicleType,
        vendor: { id: v.vendorId, name: vendorName },
        driver: driver ? { id: driver.id, name: driver.name, phone: driver.phone } : null,
        trip: trip
          ? {
              id: trip.id,
              code: trip.code,
              status: trip.status,
              destination: stops[stops.length - 1]?.name ?? "—",
              etaAt: progress?.etaAt?.toISOString() ?? null,
              progressPct: progress?.progressPct ?? null,
            }
          : null,
        latitude: s.latitude,
        longitude: s.longitude,
        speedKph: s.speedKph,
        heading: s.heading,
        ignition: s.ignition,
        motion: s.motion as VehicleLive["motion"],
        motionSince: s.motionSince.toISOString(),
        connectivity: s.connectivity as VehicleLive["connectivity"],
        lastAt: s.lastAt.toISOString(),
        fuelLevelPct: s.fuelLevelPct,
        odometerKm: s.odometerKm,
        displayStatus: vehicleDisplayStatus({
          lifecycle: v.lifecycleStatus as VehicleLifecycle,
          operational: v.operationalStatus as VehicleOperational,
          telemetry: s.connectivity === "offline" ? "offline" : s.motion === "moving" ? "running" : "idle",
        }),
        overspeed: (s.speedKph ?? 0) > settings.overspeedKph && s.connectivity !== "offline",
        geofences: fenceRows.filter((f) => inside.includes(f.id)),
      };
    });
  }

  history(vehicleId: string, from: Date, to: Date, maxPoints: number): Promise<TrackResponse> {
    if (to <= from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    if (to.getTime() - from.getTime() > 7 * 86_400_000) throw Errors.validation([{ path: "to", message: "Choose at most 7 days" }]);
    return this.db.tx(async (tx) => {
      found((await tx.select({ id: vehicles.id }).from(vehicles).where(and(eq(vehicles.id, vehicleId), isNull(vehicles.deletedAt))))[0], "Vehicle");
      const rows = await tx
        .select({ ts: telemetryPoints.ts, latitude: telemetryPoints.latitude, longitude: telemetryPoints.longitude, speedKph: telemetryPoints.speedKph, ignition: telemetryPoints.ignition })
        .from(telemetryPoints)
        .where(and(eq(telemetryPoints.vehicleId, vehicleId), eq(telemetryPoints.quality, "ok"), gte(telemetryPoints.ts, from), lte(telemetryPoints.ts, to)))
        .orderBy(asc(telemetryPoints.ts));
      const distanceKm = Math.round(drivenDistanceKm(rows.map((r) => ({ ...r, timestamp: r.ts }))) * 10) / 10;
      const step = Math.ceil(rows.length / maxPoints);
      const kept = step > 1 ? rows.filter((_, i) => i % step === 0 || i === rows.length - 1) : rows;
      return {
        points: kept.map((p) => ({ ts: p.ts.toISOString(), latitude: p.latitude, longitude: p.longitude, speedKph: p.speedKph, ignition: p.ignition })),
        distanceKm,
        sampled: step > 1,
      };
    });
  }

  health(): Promise<GpsHealth> {
    return this.db.tx(async (tx) => {
      const active = await tx
        .select({
          id: vehicles.id,
          reg: vehicles.registrationNumber,
          vendorName: vendors.name,
          hasGps: sql<boolean>`exists (select 1 from ${deviceAssignments} a where a.vehicle_id = ${vehicles.id} and a.device_kind = 'gps' and a.ends_at is null)`,
          connectivity: vehicleStates.connectivity,
          lastAt: vehicleStates.lastAt,
          lastInvalidAt: vehicleStates.lastInvalidAt,
          lastInvalidReason: vehicleStates.lastInvalidReason,
        })
        .from(vehicles)
        .innerJoin(vendors, eq(vendors.id, vehicles.vendorId))
        .leftJoin(vehicleStates, eq(vehicleStates.vehicleId, vehicles.id))
        .where(and(isNull(vehicles.deletedAt), eq(vehicles.lifecycleStatus, "active")))
        .orderBy(asc(vehicles.registrationNumber));
      const dayAgo = Date.now() - 86_400_000;
      const withGps = active.filter((v) => v.hasGps);
      const count = (c: string) => withGps.filter((v) => v.connectivity === c).length;
      const order = { offline: 0, never: 1, stale: 2, online: 3 } as const;
      return {
        online: count("online"),
        stale: count("stale"),
        offline: count("offline"),
        awaitingFirstPosition: withGps.filter((v) => !v.connectivity).length,
        withoutDevice: active.length - withGps.length,
        invalidLast24h: withGps.filter((v) => v.lastInvalidAt && v.lastInvalidAt.getTime() > dayAgo).length,
        vehicles: withGps
          .map((v) => ({
            vehicleId: v.id,
            registrationNumber: v.reg,
            vendorName: v.vendorName,
            connectivity: (v.connectivity ?? "never") as GpsHealth["vehicles"][number]["connectivity"],
            lastAt: v.lastAt?.toISOString() ?? null,
            lastInvalidAt: v.lastInvalidAt?.toISOString() ?? null,
            lastInvalidReason: v.lastInvalidReason,
          }))
          .sort((a, b) => order[a.connectivity] - order[b.connectivity] || a.registrationNumber.localeCompare(b.registrationNumber)),
      };
    });
  }

  // ── provider accounts ──

  listAccounts(): Promise<GpsAccountItem[]> {
    return this.db.tx(async (tx) => (await tx.select().from(gpsAccounts).orderBy(asc(gpsAccounts.name))).map(accountItem));
  }

  async createAccount(actor: AuthContext, input: { provider: GpsProvider; name: string }): Promise<GpsAccountSecret> {
    const token = randomToken(32);
    const id = uuidv7();
    const row = await this.db.tx(async (tx) => {
      const [created] = await tx
        .insert(gpsAccounts)
        .values({ id, tenantId: actor.tenantId!, provider: input.provider, name: input.name, tokenHash: sha256Hex(token), tokenHint: token.slice(-4), createdBy: actor.userId, updatedBy: actor.userId })
        .returning();
      await this.audit.record(tx, { action: "gps_account.created", entityType: "gps_account", entityId: id, after: { provider: input.provider, name: input.name } });
      return created!;
    });
    return { ...accountItem(row), token };
  }

  async updateAccount(actor: AuthContext, id: string, input: { name?: string; status?: "active" | "disabled"; version: number }): Promise<GpsAccountItem> {
    return this.db.tx(async (tx) => {
      const current = found((await tx.select().from(gpsAccounts).where(eq(gpsAccounts.id, id)).for("update"))[0], "GPS account");
      assertVersion(current, input.version);
      const [row] = await tx
        .update(gpsAccounts)
        .set({ ...(input.name ? { name: input.name } : {}), ...(input.status ? { status: input.status } : {}), updatedBy: actor.userId, version: bumpVersion(gpsAccounts.version) })
        .where(eq(gpsAccounts.id, id))
        .returning();
      await this.audit.record(tx, { action: "gps_account.updated", entityType: "gps_account", entityId: id, before: { name: current.name, status: current.status }, after: input });
      return accountItem(row!);
    });
  }

  /** New token; the old one stops working immediately. */
  async rotateToken(actor: AuthContext, id: string): Promise<GpsAccountSecret> {
    const token = randomToken(32);
    const row = await this.db.tx(async (tx) => {
      found((await tx.select({ id: gpsAccounts.id }).from(gpsAccounts).where(eq(gpsAccounts.id, id)))[0], "GPS account");
      const [updated] = await tx
        .update(gpsAccounts)
        .set({ tokenHash: sha256Hex(token), tokenHint: token.slice(-4), updatedBy: actor.userId, version: bumpVersion(gpsAccounts.version) })
        .where(eq(gpsAccounts.id, id))
        .returning();
      await this.audit.record(tx, { action: "gps_account.token_rotated", entityType: "gps_account", entityId: id });
      return updated!;
    });
    return { ...accountItem(row), token };
  }
}
