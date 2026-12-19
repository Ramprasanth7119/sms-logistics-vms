import { describe, expect, it } from "vitest";
import { busyByTrip } from "./busy-trips";

const trip = (id: string, status: Parameters<typeof busyByTrip>[0][number]["status"], heldFromStatus: typeof status | null = null) => ({
  id,
  code: `TRP-${id}`,
  status,
  heldFromStatus,
  vehicle: { id: `v${id}` },
  driver: { id: `d${id}` },
});

describe("busyByTrip", () => {
  it("holds the truck and driver of a trip that is assigned, on the road, or held from either", () => {
    const b = busyByTrip([trip("1", "assigned"), trip("2", "running"), trip("3", "on_hold", "assigned"), trip("4", "on_hold", "arrived")], "x");
    expect([...b.vehicles]).toEqual([["v1", "TRP-1"], ["v2", "TRP-2"], ["v3", "TRP-3"], ["v4", "TRP-4"]]);
    expect([...b.drivers.keys()]).toEqual(["d1", "d2", "d3", "d4"]);
  });

  it("leaves out planned and finished trips, a hold before assignment, and the trip being worked on", () => {
    const b = busyByTrip([trip("1", "draft"), trip("2", "scheduled"), trip("3", "completed"), trip("4", "on_hold", "scheduled"), trip("5", "running")], "5");
    expect(b.vehicles.size + b.drivers.size).toBe(0);
  });

  it("accepts a trip with no truck or driver yet", () => {
    expect(busyByTrip([{ ...trip("1", "assigned"), vehicle: null, driver: null }], "x").vehicles.size).toBe(0);
  });
});
