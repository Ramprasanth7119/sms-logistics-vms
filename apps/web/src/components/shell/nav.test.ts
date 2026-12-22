import { type Permission, SYSTEM_ROLES, type SystemRoleKey } from "@vms/permissions";
import { describe, expect, it } from "vitest";
import { deskHome, deskMayOpen, pathActive, titleFor, visibleNav } from "./nav";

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
    expect(menu("trip_desk")).toEqual(["/trips", "/trips/sheet"]);
  });
});

describe("Milk section in the menu", () => {
  const held = (role: SystemRoleKey) => {
    const perms = SYSTEM_ROLES[role].permissions;
    return (p: Permission | Permission[]) => (Array.isArray(p) ? p : [p]).every((x) => perms.includes(x));
  };
  const milkLinks = (role: SystemRoleKey, milk: boolean) =>
    visibleNav(held(role), false, true, role, milk)
      .flatMap((s) => s.items.map((i) => i.href))
      .filter((h) => h === "/milk" || h.startsWith("/milk/"));
  const SIX = ["/milk", "/milk/tracking", "/milk/cold-chain", "/milk/fuel", "/milk/report", "/milk/tankers"];

  it("gives the admin, the finance menu and a Milk desk the six Milk pages", () => {
    for (const role of ["tenant_admin", "finance_manager", "trip_desk"] as const) expect(milkLinks(role, true), role).toEqual(SIX);
  });
  it("shows none of them when the login may not see Milk, even with the same role", () => {
    for (const role of ["tenant_admin", "finance_manager", "trip_desk", "operations_manager"] as const) expect(milkLinks(role, false), role).toEqual([]);
  });
  it("lets a Milk desk open the Milk addresses, and other desks only their trips", () => {
    expect(deskMayOpen("/milk/cold-chain", true)).toBe(true);
    expect(deskMayOpen("/milk/cold-chain", false)).toBe(false);
    expect(deskMayOpen("/milk", false)).toBe(false);
    expect(deskMayOpen("/trips/sheet", false)).toBe(true);
    expect(deskMayOpen("/finance", true)).toBe(false);
  });
});

describe("a Trip Desk for Milk only", () => {
  const held = SYSTEM_ROLES.trip_desk.permissions;
  const can = (p: Permission | Permission[]) => (Array.isArray(p) ? p : [p]).every((x) => held.includes(x));
  const links = (milk: boolean, milkOnly: boolean) => visibleNav(can, false, true, "trip_desk", milk, milkOnly).flatMap((s) => s.items.map((i) => i.href));
  const SIX = ["/milk", "/milk/tracking", "/milk/cold-chain", "/milk/fuel", "/milk/report", "/milk/tankers"];

  it("gets the Milk pages instead of the shared Trips and Sheet, and lands on the Milk overview", () => {
    expect(links(true, true)).toEqual(SIX);
    expect(deskHome(true)).toBe("/milk");
    expect(deskHome(false)).toBe("/trips");
  });
  it("keeps Trips and Sheet for a desk with Milk and another client", () => {
    expect(links(true, false)).toEqual(["/trips", "/trips/sheet", ...SIX]);
  });
  it("is sent away from the shared trip pages, and still opens its own settings", () => {
    expect(deskMayOpen("/trips", true, true)).toBe(false);
    expect(deskMayOpen("/trips/sheet", true, true)).toBe(false);
    expect(deskMayOpen("/milk/report", true, true)).toBe(true);
    expect(deskMayOpen("/settings/security", true, true)).toBe(true);
    expect(deskMayOpen("/finance", true, true)).toBe(false);
  });
  it("changes nothing for the other roles", () => {
    const admin = SYSTEM_ROLES.tenant_admin.permissions;
    const canAdmin = (p: Permission | Permission[]) => (Array.isArray(p) ? p : [p]).every((x) => admin.includes(x));
    const hrefs = (milkOnly: boolean) => visibleNav(canAdmin, false, true, "tenant_admin", true, milkOnly).flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs(true)).toEqual(hrefs(false));
  });
});

describe("Milk page titles and current page", () => {
  it("names each Milk page, and keeps the overview from being current on the others", () => {
    expect(titleFor("/milk")).toBe("Milk overview");
    expect(titleFor("/milk/cold-chain")).toBe("Cold chain");
    expect(titleFor("/trips/view")).toBe("Trips");
    expect(pathActive("/milk/fuel", "/milk")).toBe(false);
    expect(pathActive("/milk/fuel", "/milk/fuel")).toBe(true);
    expect(pathActive("/milk", "/milk")).toBe(true);
  });
});
