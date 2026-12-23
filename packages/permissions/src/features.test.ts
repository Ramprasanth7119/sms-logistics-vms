import { describe, expect, it } from "vitest";
import { isPermission, TENANT_PERMISSIONS, type Permission } from "./catalog";
import { featureOf, FEATURES, featuresOfRole, narrowPermissions } from "./features";
import { SYSTEM_ROLE_KEYS, SYSTEM_ROLES } from "./roles";

describe("login features", () => {
  it("keeps the whole role when no features are given", () => {
    for (const key of SYSTEM_ROLE_KEYS) {
      expect(narrowPermissions(SYSTEM_ROLES[key].permissions, null), key).toEqual([...SYSTEM_ROLES[key].permissions]);
      expect(narrowPermissions(SYSTEM_ROLES[key].permissions, undefined), key).toEqual([...SYSTEM_ROLES[key].permissions]);
    }
  });

  it("keeps only the permissions of ticked features, plus those in no feature", () => {
    const role: Permission[] = ["trip.read", "trip.start", "fuel.read", "advance.read", "advance.own", "client_trip.read"];
    expect(narrowPermissions(role, ["trips", "trip_steps"])).toEqual(["trip.read", "trip.start", "advance.own", "client_trip.read"]);
    expect(narrowPermissions(role, [])).toEqual(["advance.own", "client_trip.read"]);
  });

  it("never adds a permission the role lacks", () => {
    const every = FEATURES.map((f) => f.key);
    for (const key of SYSTEM_ROLE_KEYS) {
      const role = SYSTEM_ROLES[key].permissions;
      for (const ticks of [every, ...every.map((f) => [f])]) {
        for (const p of narrowPermissions(role, ticks)) expect(role, `${key} ${ticks.join()}`).toContain(p);
      }
    }
    expect(narrowPermissions(SYSTEM_ROLES.trip_desk.permissions, ["finance"])).toEqual([]);
  });

  it("offers a role only the features it has something of", () => {
    expect(featuresOfRole(SYSTEM_ROLES.trip_desk.permissions)).toEqual(["trips", "trip_steps", "files", "import"]);
    expect(featuresOfRole(SYSTEM_ROLES.client_viewer.permissions)).toEqual([]);
  });

  it("groups only real permissions, each in one feature", () => {
    const all = FEATURES.flatMap((f): readonly Permission[] => f.permissions);
    for (const p of all) {
      expect(isPermission(p), p).toBe(true);
      expect(TENANT_PERMISSIONS, p).toContain(p);
    }
    expect(new Set(all).size).toBe(all.length);
    for (const f of FEATURES) for (const p of f.permissions) expect(featureOf(p)).toBe(f.key);
  });
});
