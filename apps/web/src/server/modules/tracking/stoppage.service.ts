import "server-only";
import { col } from "@/server/core/mongo";
import { found } from "@/server/core/query";
import { geofenceCovers } from "./geometry";
import { analyseMovement, type Movement, type Stop, type TrackPoint } from "./stoppage";

export interface VehicleMovement extends Movement {
  registrationNumber: string;
  points: number;
  /** Some positions came from the Demo simulation's devices (demo.ts). */
  simulated: boolean;
  stops: (Stop & { zones: string[] })[];
}

/** Stops, times and distance of one vehicle in [from, to), with the geofences each stop was in. */
export async function vehicleMovement(vehicleId: string, from: Date, to: Date): Promise<VehicleMovement> {
  const vehicle = await col("vehicles").findOne({ _id: vehicleId, deletedAt: null }, { projection: { registrationNumber: 1, vendorId: 1 } });
  const { registrationNumber, vendorId } = found(vehicle, "Vehicle");
  const cursor = await col("telemetry_points")
    .find({ vehicleId, quality: "ok", ts: { $gte: from, $lt: to } }, { sort: { ts: 1 }, projection: { _id: 0, ts: 1, latitude: 1, longitude: 1, speedKph: 1, ignition: 1, deviceId: 1 } })
    .cursor();
  const points: TrackPoint[] = [];
  const devices = new Set<string>();
  for await (const r of cursor) {
    points.push({ timestamp: r.ts as Date, latitude: r.latitude as number, longitude: r.longitude as number, speedKph: (r.speedKph as number | null) ?? null, ignition: (r.ignition as boolean | null) ?? null });
    if (r.deviceId) devices.add(String(r.deviceId));
  }
  const movement = analyseMovement(points);
  const fences = movement.stops.length
    ? await col("geofences")
        .find({ status: "active", deletedAt: null, $or: [{ vendorId: null }, { vendorId }] }, { sort: { name: 1 }, projection: { name: 1, shape: 1, centerLat: 1, centerLng: 1, radiusM: 1, polygon: 1 } })
        .toArray()
    : [];
  const simulated = devices.size ? await col("devices").findOne({ _id: { $in: [...devices] }, provider: "mockgps", identifier: { $regex: "^DEMO-SIM-" } }, { projection: { _id: 1 } }) : null;
  return {
    ...movement,
    registrationNumber: String(registrationNumber),
    points: points.length,
    simulated: !!simulated,
    stops: movement.stops.map((s) => ({
      ...s,
      zones: fences
        .filter((f) => geofenceCovers(f as unknown as Parameters<typeof geofenceCovers>[0], { lat: s.latitude, lng: s.longitude }))
        .map((f) => String(f.name)),
    })),
  };
}
