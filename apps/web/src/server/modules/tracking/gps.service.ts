import "server-only";
import type { GpsAccountItem, GpsAccountSecret, GpsHealth, GpsProvider, LiveResponse, TrackResponse, VehicleLive } from "@vms/contracts";
import { drivenDistanceKm, type TripStatus, uuidv7, vehicleDisplayStatus, type VehicleLifecycle, type VehicleOperational } from "@vms/domain";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { randomToken, sha256Hex } from "@/server/core/crypto";
import { Errors } from "@/server/core/errors";
import { col, type Doc, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, found } from "@/server/core/query";
import { trackingSettings } from "@/server/core/tenant-settings";
import { tripProgress } from "@/server/modules/trips/trip-progress";

// Port of apps/api/src/modules/tracking/gps.service.ts.

const UNDERWAY = ["dispatched", "running", "arrived", "on_hold"];

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : new Date(d as string).toISOString());

function accountItem(a: Doc): GpsAccountItem {
  return {
    id: String(a._id),
    provider: a.provider as GpsProvider,
    name: a.name,
    tokenHint: a.tokenHint,
    status: a.status as "active" | "disabled",
    lastSeenAt: iso(a.lastSeenAt),
    lastError: a.lastError ?? null,
    lastErrorAt: iso(a.lastErrorAt),
    pointsReceived: Number(a.pointsReceived ?? 0),
    webhookPath: `/gps/providers/${a.provider}/webhook`,
    version: a.version,
  };
}

/** Live positions, GPS history and health, and provider accounts. */
export class GpsService {
  // ── live ──

  live(): Promise<LiveResponse> {
    return tx(async () => {
      const settings = await trackingSettings();
      const items = await this.liveItems();
      // count(distinct vehicle_id) of open GPS installs on active vehicles that have no vehicle_states row yet
      const installed = (await col("device_assignments").distinct("vehicleId", { deviceKind: "gps", endsAt: null })) as string[];
      let awaiting = 0;
      if (installed.length) {
        const active = (await col("vehicles").find({ _id: { $in: installed }, deletedAt: null, lifecycleStatus: "active" }, { projection: { _id: 1 } }).toArray()).map((v) => String(v._id));
        if (active.length) {
          const withState = new Set((await col("vehicle_states").find({ vehicleId: { $in: active } }, { projection: { vehicleId: 1 } }).toArray()).map((s) => String(s.vehicleId)));
          awaiting = active.filter((id) => !withState.has(id)).length;
        }
      }
      return { items, awaitingFirstPosition: awaiting, overspeedKph: settings.overspeedKph, serverTime: new Date().toISOString() };
    });
  }

  current(vehicleId: string): Promise<VehicleLive> {
    return tx(async () => {
      const [item] = await this.liveItems([vehicleId]);
      if (item) return item;
      found(await col("vehicles").findOne({ _id: vehicleId, deletedAt: null }, { projection: { _id: 1 } }), "Vehicle");
      throw Errors.notFound("GPS position for this vehicle");
    });
  }

  /** Live view of vehicles with a known position (all visible ones, or the given ids). */
  async liveItems(vehicleIds?: string[]): Promise<VehicleLive[]> {
    const settings = await trackingSettings();
    const states = await col("vehicle_states").find(vehicleIds ? { vehicleId: { $in: vehicleIds } } : {}).toArray();
    if (!states.length) return [];
    // inner joins: vehicles (not deleted, not archived) and their vendor
    const vehicleRows = await col("vehicles")
      .find({ _id: { $in: states.map((s) => String(s.vehicleId)) }, deletedAt: null, lifecycleStatus: { $ne: "archived" } })
      .toArray();
    const vendorRows = await col("vendors")
      .find({ _id: { $in: [...new Set(vehicleRows.map((v) => String(v.vendorId)))] } }, { projection: { _id: 1, name: 1 } })
      .toArray();
    const vehicleById = new Map(vehicleRows.map((v) => [String(v._id), v]));
    const vendorName = new Map(vendorRows.map((v) => [String(v._id), String(v.name)]));
    const rows = states
      .map((s) => {
        const v = vehicleById.get(String(s.vehicleId));
        return v && vendorName.has(String(v.vendorId)) ? { s, v, vendorName: vendorName.get(String(v.vendorId))! } : null;
      })
      .filter((r): r is { s: Doc; v: Doc; vendorName: string } => r !== null)
      .sort((a, b) => String(a.v.registrationNumber).localeCompare(String(b.v.registrationNumber)));
    if (!rows.length) return [];
    const ids = rows.map((r) => String(r.v._id));

    const assignments = await col("vehicle_driver_assignments").find({ vehicleId: { $in: ids }, endsAt: null }, { projection: { vehicleId: 1, driverId: 1 } }).toArray();
    const driverDocs = assignments.length
      ? await col("drivers").find({ _id: { $in: assignments.map((a) => String(a.driverId)) } }, { projection: { _id: 1, name: 1, phone: 1 } }).toArray()
      : [];
    const driverRows = assignments
      .map((a) => {
        const d = driverDocs.find((x) => String(x._id) === String(a.driverId));
        return d ? { vehicleId: String(a.vehicleId), id: String(d._id), name: String(d.name), phone: String(d.phone) } : null;
      })
      .filter((d): d is { vehicleId: string; id: string; name: string; phone: string } => d !== null);
    const tripRows = await col("trips").find({ vehicleId: { $in: ids }, status: { $in: UNDERWAY }, deletedAt: null }).toArray();
    const fenceIds = [...new Set(rows.flatMap((r) => Object.keys((r.s.insideGeofences as object) ?? {})))];
    const fenceRows = fenceIds.length ? await col("geofences").find({ _id: { $in: fenceIds } }, { projection: { _id: 1, name: 1 } }).toArray() : [];
    // positions from the Demo simulation's devices (demo.ts) are marked, never shown as real GPS
    const demoDevices = new Set(
      (
        await col("devices")
          .find({ _id: { $in: rows.map((r) => String(r.s.deviceId ?? "")) }, provider: "mockgps", identifier: { $regex: "^DEMO-SIM-" } }, { projection: { _id: 1 } })
          .toArray()
      ).map((d) => String(d._id)),
    );
    const stopRows = tripRows.length
      ? await col("trip_stops")
          .find({ tripId: { $in: tripRows.map((t) => String(t._id)) } }, { sort: { seq: 1 }, projection: { tripId: 1, seq: 1, name: 1, latitude: 1, longitude: 1 } })
          .toArray()
      : [];
    const now = new Date();
    return rows.map(({ s, v, vendorName }) => {
      const vehicleId = String(v._id);
      const driver = driverRows.find((d) => d.vehicleId === vehicleId);
      const trip = tripRows.find((t) => String(t.vehicleId) === vehicleId);
      const stops = trip ? stopRows.filter((x) => String(x.tripId) === String(trip._id)) : [];
      const progress = trip
        ? tripProgress(
            {
              status: trip.status as TripStatus,
              plannedDepartureAt: trip.plannedDepartureAt ?? null,
              expectedArrivalAt: trip.expectedArrivalAt ?? null,
              startedAt: trip.startedAt ?? null,
              arrivedAt: trip.arrivedAt ?? null,
              origin: stops[0] as unknown as { latitude: number | null; longitude: number | null } | undefined,
              destination: stops[stops.length - 1] as unknown as { latitude: number | null; longitude: number | null } | undefined,
              position: { latitude: s.latitude, longitude: s.longitude },
            },
            now,
          )
        : null;
      const inside = Object.keys((s.insideGeofences as object) ?? {});
      return {
        vehicleId,
        registrationNumber: v.registrationNumber,
        vehicleType: v.vehicleType,
        vendor: { id: String(v.vendorId), name: vendorName },
        driver: driver ? { id: driver.id, name: driver.name, phone: driver.phone } : null,
        trip: trip
          ? {
              id: String(trip._id),
              code: trip.code,
              status: trip.status,
              destination: (stops[stops.length - 1]?.name as string | undefined) ?? "—",
              etaAt: progress?.etaAt?.toISOString() ?? null,
              progressPct: progress?.progressPct ?? null,
            }
          : null,
        latitude: s.latitude,
        longitude: s.longitude,
        speedKph: s.speedKph ?? null,
        heading: s.heading ?? null,
        ignition: s.ignition ?? null,
        motion: s.motion as VehicleLive["motion"],
        motionSince: iso(s.motionSince)!,
        connectivity: s.connectivity as VehicleLive["connectivity"],
        lastAt: iso(s.lastAt)!,
        fuelLevelPct: s.fuelLevelPct ?? null,
        odometerKm: s.odometerKm ?? null,
        displayStatus: vehicleDisplayStatus({
          lifecycle: v.lifecycleStatus as VehicleLifecycle,
          operational: v.operationalStatus as VehicleOperational,
          telemetry: s.connectivity === "offline" ? "offline" : s.motion === "moving" ? "running" : "idle",
        }),
        overspeed: (s.speedKph ?? 0) > settings.overspeedKph && s.connectivity !== "offline",
        geofences: fenceRows.filter((f) => inside.includes(String(f._id))).map((f) => ({ id: String(f._id), name: String(f.name) })),
        simulated: demoDevices.has(String(s.deviceId ?? "")),
      };
    });
  }

  history(vehicleId: string, from: Date, to: Date, maxPoints: number): Promise<TrackResponse> {
    if (to <= from) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);
    if (to.getTime() - from.getTime() > 7 * 86_400_000) throw Errors.validation([{ path: "to", message: "Choose at most 7 days" }]);
    return tx(async () => {
      found(await col("vehicles").findOne({ _id: vehicleId, deletedAt: null }, { projection: { _id: 1 } }), "Vehicle");
      const rows = await col("telemetry_points")
        .find(
          { vehicleId, quality: "ok", ts: { $gte: from, $lte: to } },
          { sort: { ts: 1 }, projection: { _id: 0, ts: 1, latitude: 1, longitude: 1, speedKph: 1, ignition: 1 } },
        )
        .toArray();
      const distanceKm = Math.round(drivenDistanceKm(rows.map((r) => ({ latitude: r.latitude, longitude: r.longitude, speedKph: r.speedKph ?? null, timestamp: r.ts as Date }))) * 10) / 10;
      const step = Math.ceil(rows.length / maxPoints);
      const kept = step > 1 ? rows.filter((_, i) => i % step === 0 || i === rows.length - 1) : rows;
      return {
        points: kept.map((p) => ({ ts: (p.ts as Date).toISOString(), latitude: p.latitude, longitude: p.longitude, speedKph: p.speedKph ?? null, ignition: p.ignition ?? null })),
        distanceKm,
        sampled: step > 1,
      };
    });
  }

  health(): Promise<GpsHealth> {
    return tx(async () => {
      const vehicleRows = await col("vehicles")
        .find({ deletedAt: null, lifecycleStatus: "active" }, { projection: { _id: 1, registrationNumber: 1, vendorId: 1 } })
        .toArray();
      const vendorRows = await col("vendors")
        .find({ _id: { $in: [...new Set(vehicleRows.map((v) => String(v.vendorId)))] } }, { projection: { _id: 1, name: 1 } })
        .toArray();
      const vendorName = new Map(vendorRows.map((v) => [String(v._id), String(v.name)]));
      const ids = vehicleRows.map((v) => String(v._id));
      const gpsVehicles = new Set((await col("device_assignments").distinct("vehicleId", { vehicleId: { $in: ids }, deviceKind: "gps", endsAt: null })) as string[]);
      const states = await col("vehicle_states")
        .find({ vehicleId: { $in: ids } }, { projection: { vehicleId: 1, connectivity: 1, lastAt: 1, lastInvalidAt: 1, lastInvalidReason: 1 } })
        .toArray();
      const stateOf = new Map(states.map((s) => [String(s.vehicleId), s]));
      const active = vehicleRows
        .filter((v) => vendorName.has(String(v.vendorId)))
        .map((v) => {
          const s = stateOf.get(String(v._id));
          return {
            id: String(v._id),
            reg: String(v.registrationNumber),
            vendorName: vendorName.get(String(v.vendorId))!,
            hasGps: gpsVehicles.has(String(v._id)),
            connectivity: (s?.connectivity as string | undefined) ?? null,
            lastAt: (s?.lastAt as Date | undefined) ?? null,
            lastInvalidAt: (s?.lastInvalidAt as Date | null | undefined) ?? null,
            lastInvalidReason: (s?.lastInvalidReason as string | null | undefined) ?? null,
          };
        });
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
        invalidLast24h: withGps.filter((v) => v.lastInvalidAt && new Date(v.lastInvalidAt).getTime() > dayAgo).length,
        vehicles: withGps
          .map((v) => ({
            vehicleId: v.id,
            registrationNumber: v.reg,
            vendorName: v.vendorName,
            connectivity: (v.connectivity ?? "never") as GpsHealth["vehicles"][number]["connectivity"],
            lastAt: iso(v.lastAt),
            lastInvalidAt: iso(v.lastInvalidAt),
            lastInvalidReason: v.lastInvalidReason,
          }))
          .sort((a, b) => order[a.connectivity] - order[b.connectivity] || a.registrationNumber.localeCompare(b.registrationNumber)),
      };
    });
  }

  // ── provider accounts ──

  listAccounts(): Promise<GpsAccountItem[]> {
    return tx(async () => (await col("gps_accounts").find({}, { sort: { name: 1 } }).toArray()).map(accountItem));
  }

  async createAccount(actor: AuthContext, input: { provider: GpsProvider; name: string }): Promise<GpsAccountSecret> {
    const token = randomToken(32);
    const id = uuidv7();
    const row = await tx(async () => {
      await col("gps_accounts").insertOne({
        id,
        tenantId: actor.tenantId!,
        provider: input.provider,
        name: input.name,
        tokenHash: sha256Hex(token),
        tokenHint: token.slice(-4),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await auditService.record({ action: "gps_account.created", entityType: "gps_account", entityId: id, after: { provider: input.provider, name: input.name } });
      return (await col("gps_accounts").findOne({ _id: id }))!;
    });
    return { ...accountItem(row), token };
  }

  async updateAccount(actor: AuthContext, id: string, input: { name?: string; status?: "active" | "disabled"; version: number }): Promise<GpsAccountItem> {
    return tx(async () => {
      const current = found(await col("gps_accounts").findOne({ _id: id }), "GPS account");
      assertVersion(current as unknown as { version: number }, input.version);
      const row = await col("gps_accounts").findOneAndUpdate(
        { _id: id },
        { $set: { ...(input.name ? { name: input.name } : {}), ...(input.status ? { status: input.status } : {}), updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({ action: "gps_account.updated", entityType: "gps_account", entityId: id, before: { name: current.name, status: current.status }, after: input });
      return accountItem(row!);
    });
  }

  /** New token; the old one stops working immediately. */
  async rotateToken(actor: AuthContext, id: string): Promise<GpsAccountSecret> {
    const token = randomToken(32);
    const row = await tx(async () => {
      found(await col("gps_accounts").findOne({ _id: id }, { projection: { _id: 1 } }), "GPS account");
      const updated = await col("gps_accounts").findOneAndUpdate(
        { _id: id },
        { $set: { tokenHash: sha256Hex(token), tokenHint: token.slice(-4), updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await auditService.record({ action: "gps_account.token_rotated", entityType: "gps_account", entityId: id });
      return updated!;
    });
    return { ...accountItem(row), token };
  }
}

export const gpsService = new GpsService();
