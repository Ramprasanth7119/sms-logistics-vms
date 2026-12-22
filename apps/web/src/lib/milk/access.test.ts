import type { MeResponse } from "@vms/contracts";
import { SYSTEM_ROLES, type SystemRoleKey } from "@vms/permissions";
import { describe, expect, it } from "vitest";
import { canSeeMilk, isMilkCustomer, isMilkOnlyDesk, isMilkPath } from "./access";

const TENANT = { id: "t", name: "SMS", slug: "sms", countryCode: "IN", currency: "INR", timezone: "Asia/Kolkata" };

/** A profile as /auth/me builds it for a role, with the clients a desk has ticked. */
function me(role: SystemRoleKey, customers: string[] = []): Pick<MeResponse, "membership" | "permissions" | "tenant"> {
  const def = SYSTEM_ROLES[role];
  return {
    tenant: TENANT,
    permissions: [...def.permissions],
    membership: { id: "m", roleKey: role, roleName: def.name, scopeType: def.allowedScopes[0]!, vendorIds: [], customers: customers.map((name, i) => ({ id: `c${i}`, name })) },
  };
}

describe("who sees the Milk section", () => {
  it("shows it to the admin and finance logins", () => {
    expect(canSeeMilk(me("tenant_admin"))).toBe(true);
    expect(canSeeMilk(me("finance_manager"))).toBe(true);
  });
  it("shows it to a Trip Desk that has the Milk client ticked, in any spelling", () => {
    expect(canSeeMilk(me("trip_desk", ["Milk"]))).toBe(true);
    expect(canSeeMilk(me("trip_desk", ["MRF", "MILK"]))).toBe(true);
    expect(canSeeMilk(me("trip_desk", [" milk "]))).toBe(true);
  });
  it("hides it from the MRF, Apollo and Apollo DC desks", () => {
    for (const c of ["MRF", "Apollo", "Apollo DC"]) expect(canSeeMilk(me("trip_desk", [c])), c).toBe(false);
    expect(canSeeMilk(me("trip_desk", ["MRF", "Apollo", "Apollo DC"]))).toBe(false);
    expect(canSeeMilk(me("trip_desk", []))).toBe(false);
  });
  it("hides it from every other role, and from a login that is not signed in to an organization", () => {
    for (const role of ["operations_manager", "fleet_manager", "vendor_admin", "vendor_operator", "driver", "viewer", "department_admin", "client_viewer"] as const) {
      expect(canSeeMilk(me(role, ["Milk"])), role).toBe(false);
    }
    expect(canSeeMilk(null)).toBe(false);
    expect(canSeeMilk({ ...me("tenant_admin"), tenant: null })).toBe(false);
    expect(canSeeMilk({ ...me("tenant_admin"), membership: null })).toBe(false);
  });
  it("knows a desk that works for Milk only", () => {
    expect(isMilkOnlyDesk(me("trip_desk", ["Milk"]))).toBe(true);
    expect(isMilkOnlyDesk(me("trip_desk", [" MILK "]))).toBe(true);
    expect(isMilkOnlyDesk(me("trip_desk", ["MRF", "Milk"]))).toBe(false);
    expect(isMilkOnlyDesk(me("trip_desk", ["MRF"]))).toBe(false);
    expect(isMilkOnlyDesk(me("trip_desk", []))).toBe(false);
    expect(isMilkOnlyDesk(me("tenant_admin"))).toBe(false);
    expect(isMilkOnlyDesk(me("client_viewer", ["Milk"]))).toBe(false);
    expect(isMilkOnlyDesk(null)).toBe(false);
  });
  it("knows the Milk customer and the Milk addresses", () => {
    expect(isMilkCustomer("Milk")).toBe(true);
    expect(isMilkCustomer("Milky Way Traders")).toBe(false);
    expect(isMilkPath("/milk")).toBe(true);
    expect(isMilkPath("/milk/cold-chain")).toBe(true);
    expect(isMilkPath("/milkshake")).toBe(false);
  });
});
