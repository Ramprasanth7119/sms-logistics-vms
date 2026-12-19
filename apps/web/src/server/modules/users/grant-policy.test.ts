import { SYSTEM_ROLES, type Permission } from "@vms/permissions";
import { describe, expect, it, vi } from "vitest";

// "server-only" throws outside a React Server bundle; it is a marker only.
vi.mock("server-only", () => ({}));

import type { AuthContext } from "@/server/core/context";
import type { AppError } from "@/server/core/errors";
import { assertCanGrant, canAssignRole } from "./grant-policy";

// Port of apps/api/src/modules/users/grant-policy.test.ts.

function actor(roleKey: keyof typeof SYSTEM_ROLES, scope: AuthContext["scope"], vendorIds: string[] = []): AuthContext {
  return {
    userId: "u",
    userName: "Actor",
    sessionId: "s",
    isPlatformAdmin: false,
    mfaVerified: true,
    tenantId: "t",
    membershipId: "m",
    roleKey,
    scope,
    vendorIds,
    customerIds: [],
    permissions: new Set<Permission>(SYSTEM_ROLES[roleKey].permissions),
  };
}

const statusOf = (fn: () => void) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return (err as AppError).status;
  }
};

describe("grant policy", () => {
  it("lets a tenant admin assign every role", () => {
    const admin = actor("tenant_admin", "tenant");
    for (const key of Object.keys(SYSTEM_ROLES) as (keyof typeof SYSTEM_ROLES)[]) expect(canAssignRole(admin, key)).toBe(true);
  });

  it("never lets a role grant more than it holds", () => {
    const vendorAdmin = actor("vendor_admin", "vendor", ["v1"]);
    expect(canAssignRole(vendorAdmin, "vendor_operator")).toBe(true);
    expect(canAssignRole(vendorAdmin, "driver")).toBe(true);
    expect(canAssignRole(vendorAdmin, "tenant_admin")).toBe(false);
    expect(canAssignRole(vendorAdmin, "finance_manager")).toBe(false);
  });

  it("checks the scope is allowed for the role", () => {
    const admin = actor("tenant_admin", "tenant");
    expect(statusOf(() => assertCanGrant(admin, "driver", "tenant", []))).toBe(422);
    expect(statusOf(() => assertCanGrant(admin, "vendor_admin", "vendor", ["v1"]))).toBe(200);
  });

  it("keeps vendor-scoped actors inside their vendors", () => {
    const vendorAdmin = actor("vendor_admin", "vendor", ["v1"]);
    expect(statusOf(() => assertCanGrant(vendorAdmin, "vendor_operator", "vendor", ["v1"]))).toBe(200);
    expect(statusOf(() => assertCanGrant(vendorAdmin, "vendor_operator", "vendor", ["v2"]))).toBe(403);
    expect(statusOf(() => assertCanGrant(vendorAdmin, "vendor_operator", "vendor", ["v1", "v2"]))).toBe(403);
    expect(statusOf(() => assertCanGrant(vendorAdmin, "viewer", "tenant", []))).toBe(403);
  });
});

describe("department and client roles", () => {
  it("the Operations Head can assign the Trip Desk role and nothing else", () => {
    const dept = actor("department_admin", "tenant");
    expect(canAssignRole(dept, "trip_desk")).toBe(true);
    for (const k of Object.keys(SYSTEM_ROLES).filter((k) => k !== "trip_desk") as (keyof typeof SYSTEM_ROLES)[]) {
      expect(canAssignRole(dept, k), k).toBe(false);
    }
  });

  it("only the tenant admin among the older roles can assign the client and Trip Desk roles", () => {
    expect(canAssignRole(actor("tenant_admin", "tenant"), "trip_desk")).toBe(true);
    expect(canAssignRole(actor("tenant_admin", "tenant"), "client_viewer")).toBe(true);
    for (const k of ["operations_manager", "fleet_manager", "finance_manager", "vendor_admin", "vendor_operator", "driver", "viewer", "department_admin"] as const) {
      expect(canAssignRole(actor(k, "tenant"), "client_viewer"), k).toBe(false);
    }
  });
});
