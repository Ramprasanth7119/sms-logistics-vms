import "server-only";
import type { AuthContext } from "../../core/context";
import { col } from "../../core/mongo";

/*
 * What a self-scoped caller (a driver) owns. The data layer limits "self" to the driver's vendors
 * only, so every service that serves drivers narrows further with these. A driver login with no
 * driver record owns nothing.
 */

/** The driver records linked to this login: one per vendor the person drives for. */
export async function myDriverIds(actor: AuthContext): Promise<string[]> {
  return (await col("drivers").distinct("_id", { userId: actor.userId, deletedAt: null })).map(String);
}

/** Vehicles the driver may act on: the ones assigned to them now, and the ones on their trips. */
export async function myVehicleIds(actor: AuthContext, driverIds?: string[]): Promise<string[]> {
  const mine = driverIds ?? (await myDriverIds(actor));
  if (!mine.length) return [];
  const [assigned, onTrips] = await Promise.all([
    col("vehicle_driver_assignments").distinct("vehicleId", { driverId: { $in: mine }, endsAt: null }),
    col("trips").distinct("vehicleId", { driverId: { $in: mine }, deletedAt: null }),
  ]);
  return [...new Set([...assigned, ...onTrips].filter(Boolean).map(String))];
}
