import type { TripListItem } from "@vms/contracts";
import { type TripStatus, UNDERWAY_TRIP_STATUSES } from "@vms/domain";

type BusyTrip = Pick<TripListItem, "id" | "code" | "status" | "heldFromStatus"> & { vehicle: { id: string } | null; driver: { id: string } | null };

const takes = (s: TripStatus | null) => s === "assigned" || (!!s && UNDERWAY_TRIP_STATUSES.includes(s));

/**
 * The trucks and drivers another trip already holds, with that trip's code. Same rule as the server
 * (BUSY in trips.service.ts): assigned or on the road, also while on hold. The server still decides.
 */
export function busyByTrip(trips: readonly BusyTrip[], exceptTripId: string): { vehicles: Map<string, string>; drivers: Map<string, string> } {
  const vehicles = new Map<string, string>();
  const drivers = new Map<string, string>();
  for (const t of trips) {
    if (t.id === exceptTripId || !takes(t.status === "on_hold" ? t.heldFromStatus : t.status)) continue;
    if (t.vehicle) vehicles.set(t.vehicle.id, t.code);
    if (t.driver) drivers.set(t.driver.id, t.code);
  }
  return { vehicles, drivers };
}
