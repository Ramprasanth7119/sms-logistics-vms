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

  it("gives the admin and a Milk desk the six Milk pages", () => {
    for (const role of ["tenant_admin", "trip_desk"] as const) expect(milkLinks(role, true), role).toEqual(SIX);
  });
  it("keeps them out of the finance and operations menus", () => {
    expect(milkLinks("finance_manager", true)).toEqual([]);
  });
  it("shows none of them when the login may not see Milk", () => {
    for (const role of ["tenant_admin", "finance_manager", "trip_desk", "operations_manager"] as const) expect(milkLinks(role, false), role).toEqual([]);
  });
  it("lets a Milk desk open the Milk addresses and its trips, and other desks only their trips", () => {
    expect(deskMayOpen("/milk/cold-chain", true)).toBe(true);
    expect(deskMayOpen("/milk/cold-chain", false)).toBe(false);
    expect(deskMayOpen("/milk", false)).toBe(false);
    for (const milk of [true, false]) {
      expect(deskMayOpen("/trips", milk)).toBe(true);
      expect(deskMayOpen("/trips/sheet", milk)).toBe(true);
      expect(deskMayOpen("/settings/security", milk)).toBe(true);
      expect(deskMayOpen("/finance", milk)).toBe(false);
    }
  });
});

describe("a Milk desk's menu and home", () => {
  const held = SYSTEM_ROLES.trip_desk.permissions;
  const can = (p: Permission | Permission[]) => (Array.isArray(p) ? p : [p]).every((x) => held.includes(x));
  const links = (milk: boolean) => visibleNav(can, false, true, "trip_desk", milk).flatMap((s) => s.items.map((i) => i.href));

  it("lands on the Command Center, with the Milk pages and also Trips and Sheet", () => {
    expect(links(true)).toEqual(["/milk", "/milk/tracking", "/milk/cold-chain", "/milk/fuel", "/milk/report", "/milk/tankers", "/trips", "/trips/sheet"]);
    expect(deskHome(true)).toBe("/milk");
  });
  it("leaves every other desk as it was", () => {
    expect(links(false)).toEqual(["/trips", "/trips/sheet"]);
    expect(deskHome(false)).toBe("/trips");
  });
});

describe("Milk page titles and current page", () => {
  it("names each Milk page, and keeps the overview from being current on the others", () => {
    expect(titleFor("/milk")).toBe("Command Center");
    expect(titleFor("/milk/cold-chain")).toBe("Cold chain");
    expect(titleFor("/trips/view")).toBe("Trips");
    expect(pathActive("/milk/fuel", "/milk")).toBe(false);
    expect(pathActive("/milk/fuel", "/milk/fuel")).toBe(true);
    expect(pathActive("/milk", "/milk")).toBe(true);
  });
});
