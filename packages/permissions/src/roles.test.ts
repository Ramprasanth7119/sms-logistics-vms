import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, PLATFORM_PERMISSIONS, isPermission } from "./catalog";
import { SYSTEM_ROLES, SYSTEM_ROLE_KEYS } from "./roles";
import { hasAll, hasAny } from "./index";

describe("permission catalog", () => {
  it("uses unique, dot-separated keys", () => {
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
    for (const key of ALL_PERMISSIONS) expect(key).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
  });

  it("recognises catalog keys only", () => {
    expect(isPermission("vehicle.read")).toBe(true);
    expect(isPermission("vehicle.fly")).toBe(false);
    expect(isPermission("constructor")).toBe(false);
  });
});

describe("system roles", () => {
  it("defines every system role key", () => {
    expect(Object.keys(SYSTEM_ROLES).sort()).toEqual([...SYSTEM_ROLE_KEYS].sort());
  });

  it.each(SYSTEM_ROLE_KEYS)("%s grants only catalog permissions and never platform permissions", (key) => {
    const role = SYSTEM_ROLES[key];
    expect(role.allowedScopes.length).toBeGreaterThan(0);
    for (const p of role.permissions) {
      expect(isPermission(p)).toBe(true);
      expect(PLATFORM_PERMISSIONS).not.toContain(p);
    }
    expect(new Set(role.permissions).size).toBe(role.permissions.length);
  });

  it("keeps vendor and driver roles out of tenant-wide scope", () => {
    expect(SYSTEM_ROLES.vendor_admin.allowedScopes).toEqual(["vendor"]);
    expect(SYSTEM_ROLES.vendor_operator.allowedScopes).toEqual(["vendor"]);
    expect(SYSTEM_ROLES.driver.allowedScopes).toEqual(["self"]);
  });

  it("does not let non-admin roles read the audit log except finance", () => {
    const withAudit = SYSTEM_ROLE_KEYS.filter((k) => SYSTEM_ROLES[k].permissions.includes("audit.read"));
    expect(withAudit.sort()).toEqual(["finance_manager", "tenant_admin"]);
  });

  it("keeps finance posting away from vendor and driver roles", () => {
    for (const key of ["vendor_admin", "vendor_operator", "driver", "viewer"] as const) {
      expect(SYSTEM_ROLES[key].permissions).not.toContain("finance.post");
      expect(SYSTEM_ROLES[key].permissions).not.toContain("finance.approve");
    }
  });
});

describe("helpers", () => {
  it("checks all / any", () => {
    expect(hasAll(["vehicle.read", "trip.read"], ["vehicle.read"])).toBe(true);
    expect(hasAll(new Set(["vehicle.read"]), ["vehicle.read", "trip.read"])).toBe(false);
    expect(hasAny(["vehicle.read"], ["trip.read", "vehicle.read"])).toBe(true);
    expect(hasAny([], ["trip.read"])).toBe(false);
  });
});
