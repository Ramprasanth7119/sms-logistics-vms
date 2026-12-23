import { type Permission, SYSTEM_ROLES, type SystemRoleKey } from "@vms/permissions";
import { describe, expect, it } from "vitest";
import { visibleNav } from "./nav";

const menu = (role: SystemRoleKey) => {
  const held = SYSTEM_ROLES[role].permissions;
  const can = (p: Permission | Permission[]) => (Array.isArray(p) ? p : [p]).every((x) => held.includes(x));
  return visibleNav(can, false, true, role).flatMap((s) => s.items.map((i) => i.href));
};

describe("menu per role", () => {
  it("shows Analytics only to roles GET /analytics lets in (report.read and finance.read)", () => {
    for (const role of ["tenant_admin", "finance_manager"] as const) expect(menu(role), role).toContain("/analytics");
    for (const role of ["department_admin", "operations_manager", "fleet_manager", "viewer"] as const) expect(menu(role), role).not.toContain("/analytics");
  });

  it("gives a Trip Desk its trips and sheet only", () => {
    expect(menu("trip_desk")).toEqual(["/trips", "/trips/sheet", "/imports"]);
  });
});
