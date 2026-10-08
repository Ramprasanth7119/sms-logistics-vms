import { vehicleDriverAssignments } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API, bearer, createTestApp, expectDbError, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

let t: TestApp;
let admin: Session;
let adminB: Session;
let mrfAdmin: Session;

beforeAll(async () => {
  t = await createTestApp();
  admin = await login(t, seededEmail("a", "admin"));
  adminB = await login(t, seededEmail("b", "admin"));
  mrfAdmin = await login(t, seededEmail("a", "mrf.admin"));
});
afterAll(() => t.close());

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const patch = (s: Session, path: string, body: object) => t.http().patch(`${API}${path}`).set(bearer(s)).send(body);

async function allVehicles(s: Session, query = "") {
  const res = await get(s, `/vehicles?limit=200${query}`);
  expect(res.status).toBe(200);
  return res.body.items as { id: string; registrationNumber: string; vendor: { id: string; name: string }; driver: { id: string } | null; hasGps: boolean; operationalStatus: string; lifecycleStatus: string; version?: number }[];
}

describe("demo fleet (spec 18)", () => {
  it("has the vehicle counts from the specification per vendor", async () => {
    const v = await allVehicles(admin, "&lifecycle=active");
    const inactive = await allVehicles(admin, "&lifecycle=inactive");
    const total = v.length + inactive.length;
    expect(total).toBe(110);
    const byVendor = (name: string) => [...v, ...inactive].filter((x) => x.vendor.name === name).length;
    expect(byVendor("MRF")).toBe(40);
    expect(byVendor("Milk")).toBe(30);
    expect(byVendor("Apollo")).toBe(25);
    expect(byVendor("Saint Tobin")).toBe(15);
  });

  it("paginates vehicles with a stable cursor", async () => {
    const first = await get(admin, "/vehicles?limit=25");
    const second = await get(admin, `/vehicles?limit=25&cursor=${first.body.nextCursor}`);
    const ids = new Set([...first.body.items, ...second.body.items].map((v: { id: string }) => v.id));
    expect(ids.size).toBe(50);
  });

  it("searches registrations however they are typed", async () => {
    const [sample] = await allVehicles(admin);
    const spaced = `${sample!.registrationNumber.slice(0, 2).toLowerCase()} ${sample!.registrationNumber.slice(2, 4)}-${sample!.registrationNumber.slice(4)}`;
    const res = await get(admin, `/vehicles?search=${encodeURIComponent(spaced)}`);
    expect(res.body.items.map((v: { id: string }) => v.id)).toContain(sample!.id);
  });
});

describe("vendor scope on fleet data", () => {
  it("shows a vendor admin only their vehicles and drivers", async () => {
    const v = await allVehicles(mrfAdmin, "&lifecycle=active");
    expect(v.length).toBeGreaterThan(30);
    expect(new Set(v.map((x) => x.vendor.name))).toEqual(new Set(["MRF"]));
    const drivers = await get(mrfAdmin, "/drivers?limit=200");
    expect(new Set(drivers.body.items.map((d: { vendor: { name: string } }) => d.vendor.name))).toEqual(new Set(["MRF"]));
  });

  it("hides other vendors' and tenants' vehicles (404)", async () => {
    const milk = (await allVehicles(admin)).find((v) => v.vendor.name === "Milk")!;
    expect((await get(mrfAdmin, `/vehicles/${milk.id}`)).status).toBe(404);
    expect((await get(adminB, `/vehicles/${milk.id}`)).status).toBe(404);
    expect((await get(adminB, `/vehicles/${milk.id}/assignments`)).body).toEqual([]);
  });

  it("does not let a vendor admin create vehicles for another vendor", async () => {
    const res = await post(mrfAdmin, "/vehicles", { registrationNumber: "TN01ZZ0001", vendorId: seeds().a.vendorIds.MILK, vehicleType: "lcv" });
    expect(res.status).toBe(422);
    expect(res.body.errors[0].path).toBe("vendorId");
  });

  it("keeps tenant B's search and compliance separate", async () => {
    const [mine] = await allVehicles(admin);
    const search = await get(adminB, `/search?q=${mine!.registrationNumber}`);
    expect(search.body.filter((r: { id: string }) => r.id === mine!.id)).toEqual([]);
  });
});

describe("vendors, customers, suppliers, branches", () => {
  it("creates and edits a vendor with optimistic concurrency", async () => {
    const code = `V${Date.now().toString().slice(-6)}`;
    const created = await post(admin, "/vendors", { code, name: "Ganesh Roadways", gstin: "27AAGCG1234K1Z3", address: { city: "Nagpur", state: "Maharashtra" } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ code, status: "active", counts: { vehicles: 0, drivers: 0 } });
    expect((await post(admin, "/vendors", { code, name: "Dup" })).status).toBe(409);
    expect((await post(admin, "/vendors", { code: `${code}X`, name: "Bad GST", gstin: "123" })).status).toBe(422);

    const edited = await patch(admin, `/vendors/${created.body.id}`, { contactName: "Ganesh Rao", version: created.body.version });
    expect(edited.body.contactName).toBe("Ganesh Rao");
    expect((await patch(admin, `/vendors/${created.body.id}`, { name: "Stale", version: created.body.version })).status).toBe(409);
    expect((await post(mrfAdmin, "/vendors", { code: "NOPE", name: "Nope" })).status).toBe(403);
  });

  it("refuses to deactivate a vendor that still has vehicles", async () => {
    const mrf = await get(admin, `/vendors/${seeds().a.vendorIds.MRF}`);
    const res = await patch(admin, `/vendors/${mrf.body.id}`, { status: "inactive", version: mrf.body.version });
    expect(res.status).toBe(409);
  });

  it("manages customers with sites", async () => {
    const code = `C${Date.now().toString().slice(-6)}`;
    const created = await post(admin, "/customers", {
      code,
      name: "Konkan Cold Chain",
      sites: [
        { name: "Ratnagiri Plant", latitude: 16.99, longitude: 73.3 },
        { name: "Vashi Depot", latitude: 19.07, longitude: 73.0 },
      ],
    });
    expect(created.status).toBe(201);
    expect(created.body.sites).toHaveLength(2);
    const keep = created.body.sites.find((s: { name: string }) => s.name === "Vashi Depot");
    const updated = await patch(admin, `/customers/${created.body.id}`, { sites: [{ ...keep }], version: created.body.version });
    expect(updated.body.sites.map((s: { name: string }) => s.name)).toEqual(["Vashi Depot"]);
    // Vendor users can read customers (they plan trips for them) but cannot manage them.
    expect((await get(mrfAdmin, `/customers/${created.body.id}`)).status).toBe(200);
    expect((await patch(mrfAdmin, `/customers/${created.body.id}`, { name: "x", version: updated.body.version })).status).toBe(403);
  });

  it("filters suppliers by type", async () => {
    const res = await get(admin, "/suppliers?type=fuel_station");
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThanOrEqual(2);
    for (const s of res.body.items) expect(s.types).toContain("fuel_station");
  });

  it("lists branches with scope-aware counts", async () => {
    const all = await get(admin, "/branches");
    const chennai = all.body.find((b: { code: string }) => b.code === "CHN");
    expect(chennai.counts.vehicles).toBe(40);
    const mine = await get(mrfAdmin, "/branches");
    expect(mine.body.find((b: { code: string }) => b.code === "PNQ").counts.vehicles).toBe(0);
    expect((await post(mrfAdmin, "/branches", { code: "XX", name: "Nope" })).status).toBe(403);
  });
});

describe("vehicles", () => {
  it("validates and normalizes registration numbers", async () => {
    const bad = await post(admin, "/vehicles", { registrationNumber: "ZZ12AB1234", vendorId: seeds().a.vendorIds.MRF, vehicleType: "hcv" });
    expect(bad.status).toBe(422);
    expect(bad.body.errors[0].message).toMatch(/state code/);

    const reg = `TN 22 Q${String(Date.now()).slice(-4)}`;
    const ok = await post(admin, "/vehicles", { registrationNumber: reg.toLowerCase(), vendorId: seeds().a.vendorIds.MRF, vehicleType: "hcv", capacityTonnes: "25.50", odometerKm: "1200.0" });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ registrationNumber: reg.replace(/\s/g, ""), displayStatus: "available", capacityTonnes: "25.50", hasGps: false });
    const dup = await post(admin, "/vehicles", { registrationNumber: reg, vendorId: seeds().a.vendorIds.MRF, vehicleType: "hcv" });
    expect(dup.status).toBe(409);
  });

  it("enforces permissions per role", async () => {
    const viewer = await login(t, seededEmail("a", "viewer"));
    const fleet = await login(t, seededEmail("a", "fleet"));
    const body = { registrationNumber: `KA01M${String(Date.now()).slice(-4)}`, vendorId: seeds().a.vendorIds.APOLLO, vehicleType: "icv" };
    expect((await post(viewer, "/vehicles", body)).status).toBe(403);
    expect((await post(fleet, "/vehicles", body)).status).toBe(201);
  });
});

describe("driver assignments", () => {
  async function freshPair(vendor: "MRF" | "MILK" = "MRF") {
    const vendorId = seeds().a.vendorIds[vendor]!;
    const suffix = String(Date.now()).slice(-5) + Math.floor(Math.random() * 90 + 10);
    const vehicle = await post(admin, "/vehicles", { registrationNumber: `${vendor === "MRF" ? "TN" : "MH"}09F${suffix.slice(-4)}`, vendorId, vehicleType: "hcv" });
    expect(vehicle.status).toBe(201);
    const driver = await post(admin, "/drivers", {
      vendorId,
      code: `T-${suffix}`,
      name: "Test Driver",
      phone: `+9195${suffix.padStart(8, "1")}`,
      licenseNumber: `TN09${suffix}0001`,
      licenseExpiry: "2030-01-01",
    });
    expect(driver.status).toBe(201);
    return { vehicle: vehicle.body, driver: driver.body };
  }

  it("assigns a driver, replaces the previous one and keeps history", async () => {
    const { vehicle, driver } = await freshPair();
    const first = await post(admin, `/vehicles/${vehicle.id}/driver`, { driverId: driver.id });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ driver: { id: driver.id }, operationalStatus: "assigned", displayStatus: "assigned" });

    const second = await freshPair();
    const replaced = await post(admin, `/vehicles/${vehicle.id}/driver`, { driverId: second.driver.id });
    expect(replaced.body.driver.id).toBe(second.driver.id);
    const history = await get(admin, `/vehicles/${vehicle.id}/assignments`);
    expect(history.body).toHaveLength(2);
    expect(history.body[1].endsAt).not.toBeNull();
    expect(history.body[0].endsAt).toBeNull();

    const ended = await post(admin, `/vehicles/${vehicle.id}/driver/end`, { reason: "Shift over" });
    expect(ended.body).toMatchObject({ driver: null, operationalStatus: "available" });
  });

  it("rejects drivers from another vendor or with an expired licence", async () => {
    const mrf = await freshPair("MRF");
    const milk = await freshPair("MILK");
    const crossVendor = await post(admin, `/vehicles/${mrf.vehicle.id}/driver`, { driverId: milk.driver.id });
    expect(crossVendor.status).toBe(422);

    await patch(admin, `/drivers/${mrf.driver.id}`, { licenseExpiry: "2020-01-01", version: mrf.driver.version });
    const expired = await post(admin, `/vehicles/${mrf.vehicle.id}/driver`, { driverId: mrf.driver.id });
    expect(expired.status).toBe(422);
    expect(expired.body.errors[0].message).toMatch(/licence expired/);
  });

  it("prevents overlapping assignments in the database itself", async () => {
    const { vehicle, driver } = await freshPair();
    await post(admin, `/vehicles/${vehicle.id}/driver`, { driverId: driver.id });
    const other = await freshPair();
    await expectDbError(
      t.owner.insert(vehicleDriverAssignments).values({
        id: uuidv7(),
        tenantId: seeds().a.tenantId,
        vendorId: seeds().a.vendorIds.MRF!,
        vehicleId: vehicle.id,
        driverId: other.driver.id,
        startsAt: new Date(Date.now() - 1000),
      }),
      /vda_vehicle_no_overlap/,
    );
  });

  it("moves a vehicle to another vendor only without an assignment, carrying its devices", async () => {
    const vehicles = await allVehicles(admin, "&lifecycle=active");
    // Not on a trip (seeded trips under way keep their vehicle).
    const target = vehicles.find((v) => v.vendor.name === "MRF" && v.driver && v.hasGps && v.operationalStatus === "assigned")!;
    const detail = await get(admin, `/vehicles/${target.id}`);
    const blocked = await patch(admin, `/vehicles/${target.id}`, { vendorId: seeds().a.vendorIds.APOLLO, version: detail.body.version });
    expect(blocked.status).toBe(409);

    const freed = await post(admin, `/vehicles/${target.id}/driver/end`, {});
    const moved = await patch(admin, `/vehicles/${target.id}`, { vendorId: seeds().a.vendorIds.APOLLO, version: freed.body.version });
    expect(moved.status).toBe(200);
    expect(moved.body.vendor.name).toBe("Apollo");
    expect(moved.body.gpsDevice?.identifier).toBe(detail.body.gpsDevice.identifier);
    // MRF's admin no longer sees it.
    expect((await get(mrfAdmin, `/vehicles/${target.id}`)).status).toBe(404);
  });

  it("ends the assignment when a vehicle is deactivated", async () => {
    const { vehicle, driver } = await freshPair();
    const assigned = await post(admin, `/vehicles/${vehicle.id}/driver`, { driverId: driver.id });
    const res = await post(admin, `/vehicles/${vehicle.id}/lifecycle`, { lifecycle: "inactive", reason: "Sold to scrap dealer", version: assigned.body.version });
    expect(res.body).toMatchObject({ lifecycleStatus: "inactive", displayStatus: "inactive", driver: null });
  });
});

describe("devices", () => {
  it("rejects IMEIs with a wrong check digit", async () => {
    const res = await post(admin, "/devices", { kind: "gps", provider: "teltonika", identifier: "490154203237519" });
    expect(res.status).toBe(422);
  });

  it("installs, blocks a second GPS in one vehicle, and removes", async () => {
    const vehicle = await post(admin, "/vehicles", { registrationNumber: `TN10G${String(Date.now()).slice(-4)}`, vendorId: seeds().a.vendorIds.MRF, vehicleType: "hcv" });
    const imeiA = "490154203237518";
    const created = await post(admin, "/devices", { kind: "gps", provider: `test${Date.now()}`, identifier: imeiA });
    expect(created.status).toBe(201);
    const installed = await post(admin, `/devices/${created.body.id}/install`, { vehicleId: vehicle.body.id });
    expect(installed.body).toMatchObject({ status: "installed", vehicle: { id: vehicle.body.id } });

    const second = await post(admin, "/devices", { kind: "gps", provider: `test2${Date.now()}`, identifier: "356938035643809" });
    const clash = await post(admin, `/devices/${second.body.id}/install`, { vehicleId: vehicle.body.id });
    expect(clash.status).toBe(409);

    const removed = await post(admin, `/devices/${created.body.id}/remove`, { reason: "Antenna damaged", markFaulty: true });
    expect(removed.body).toMatchObject({ status: "faulty", vehicle: null });
    expect((await post(admin, `/devices/${second.body.id}/install`, { vehicleId: vehicle.body.id })).status).toBe(200);
  });
});

describe("documents and compliance", () => {
  it("renews a document and keeps the previous version", async () => {
    const vehicle = await post(admin, "/vehicles", { registrationNumber: `TN11D${String(Date.now()).slice(-4)}`, vendorId: seeds().a.vendorIds.MRF, vehicleType: "hcv" });
    const doc = await post(admin, "/documents", { ownerType: "vehicle", ownerId: vehicle.body.id, docType: "insurance", number: "POL-1", issuedOn: "2025-10-01", expiresOn: "2026-09-30" });
    expect(doc.status).toBe(201);
    expect(doc.body.expiryStatus).toBe("expired");
    expect((await post(admin, "/documents", { ownerType: "vehicle", ownerId: vehicle.body.id, docType: "insurance" })).status).toBe(409);
    const wrongType = await post(admin, "/documents", { ownerType: "vehicle", ownerId: vehicle.body.id, docType: "licence" });
    expect(wrongType.status).toBe(422);

    const renewed = await post(admin, `/documents/${doc.body.id}/renew`, { number: "POL-2", issuedOn: "2026-10-01", expiresOn: "2027-09-30", version: doc.body.version });
    expect(renewed.status).toBe(201);
    expect(renewed.body).toMatchObject({ current: true, number: "POL-2", expiryStatus: "valid" });
    const history = await get(admin, `/documents?ownerId=${vehicle.body.id}&includeHistory=true`);
    expect(history.body.items).toHaveLength(2);
    const vehicleNow = await get(admin, `/vehicles/${vehicle.body.id}`);
    expect(vehicleNow.body.documentAlerts.expired).toBe(0);
  });

  it("updates the driver's licence when the licence document is renewed", async () => {
    const drivers = await get(admin, "/drivers?limit=5");
    const driver = drivers.body.items[0];
    const docs = await get(admin, `/documents?ownerType=driver&ownerId=${driver.id}`);
    const licence = docs.body.items.find((d: { docType: string }) => d.docType === "licence");
    await post(admin, `/documents/${licence.id}/renew`, { expiresOn: "2045-01-31", version: licence.version });
    const after = await get(admin, `/drivers/${driver.id}`);
    expect(after.body).toMatchObject({ licenseExpiry: "2045-01-31", licenseStatus: "valid" });
  });

  it("summarises compliance with every active vehicle counted once", async () => {
    const res = await get(admin, "/compliance/summary");
    const active = await allVehicles(admin, "&lifecycle=active");
    const v = res.body.vehicles;
    expect(v.valid + v.expiringSoon + v.expired + v.missing).toBe(active.length);
    expect(v.expired).toBeGreaterThan(0);
    expect(v.missing).toBeGreaterThan(0);
  });

  it("filters expiring and expired documents", async () => {
    const expired = await get(admin, "/documents?expiry=expired&limit=200");
    for (const d of expired.body.items) expect(d.expiryStatus).toBe("expired");
    const soon = await get(admin, "/documents?expiry=expiring_soon&limit=200");
    for (const d of soon.body.items) expect(d.daysToExpiry).toBeLessThanOrEqual(30);
  });
});

describe("driver app access", () => {
  it("gives a driver a phone sign-in limited to their own records", async () => {
    const vendorId = seeds().a.vendorIds.STOBIN!;
    const phone = `+9193${String(Date.now()).slice(-8)}`;
    const driver = await post(admin, "/drivers", { vendorId, code: `APP-${String(Date.now()).slice(-6)}`, name: "App Driver", phone, licenseNumber: `KL07${String(Date.now()).slice(-9)}`, licenseExpiry: "2031-05-05" });
    const granted = await post(admin, `/drivers/${driver.body.id}/app-access`);
    expect(granted.body.hasAppAccess).toBe(true);

    await t.http().post(`${API}/auth/otp/request`).send({ phone });
    const code = t.sms.sent.filter((m) => m.to === phone).at(-1)!.text.slice(0, 6);
    const signedIn = await t.http().post(`${API}/auth/otp/verify`).send({ phone, code });
    expect(signedIn.body.me.membership).toMatchObject({ roleKey: "driver", scopeType: "self", vendorIds: [vendorId] });
    const driverSession = { accessToken: signedIn.body.accessToken } as Session;
    // Drivers cannot browse the fleet; they only see their own documents.
    expect((await get(driverSession, "/vehicles")).status).toBe(403);
    const docs = await get(driverSession, "/documents?limit=200");
    expect(docs.status).toBe(200);
    for (const d of docs.body.items) expect(d.ownerId).toBe(driver.body.id);

    const revoked = await t.http().delete(`${API}/drivers/${driver.body.id}/app-access`).set(bearer(admin));
    expect(revoked.body.hasAppAccess).toBe(false);
    expect((await get(driverSession, "/documents")).status).toBe(401);
  });

  it("does not let a vendor admin grant app access to another vendor's driver", async () => {
    const milkDriver = (await get(admin, `/drivers?vendorId=${seeds().a.vendorIds.MILK}&limit=1`)).body.items[0];
    expect((await post(mrfAdmin, `/drivers/${milkDriver.id}/app-access`)).status).toBe(404);
  });
});

describe("global search", () => {
  it("finds vehicles and drivers the caller may see", async () => {
    const [vehicle] = await allVehicles(admin);
    const res = await get(admin, `/search?q=${vehicle!.registrationNumber.slice(0, 6)}`);
    expect(res.body.some((r: { type: string; id: string }) => r.type === "vehicle" && r.id === vehicle!.id)).toBe(true);
    const mine = await get(mrfAdmin, `/search?q=${vehicle!.registrationNumber.slice(0, 6)}`);
    for (const r of mine.body.filter((x: { type: string }) => x.type === "vehicle")) {
      expect((await get(mrfAdmin, `/vehicles/${r.id}`)).status).toBe(200);
    }
  });
});

describe("fleet statistics", () => {
  it("counts vehicles by status within the caller's scope", async () => {
    const all = await get(admin, "/vehicles/stats");
    expect(all.status).toBe(200);
    const sum = Object.values(all.body.byStatus as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(sum).toBe(all.body.total);
    expect(all.body.byStatus.inactive).toBeGreaterThan(0);
    const mrf = await get(mrfAdmin, "/vehicles/stats");
    expect(mrf.body.total).toBeLessThan(all.body.total);
  });

  it("counts drivers and licence alerts", async () => {
    const res = await get(admin, "/drivers/stats");
    expect(res.body.total).toBeGreaterThanOrEqual(122);
    expect(res.body.assigned).toBeGreaterThan(50);
    expect(res.body.licenceExpired + res.body.licenceExpiringSoon).toBeGreaterThan(0);
  });

  it("adds the fleet block to the dashboard overview", async () => {
    const res = await get(admin, "/overview");
    expect(res.body.fleet.vehicles).toBeGreaterThanOrEqual(110);
    expect(res.body.fleet.compliance.expired).toBeGreaterThan(0);
    const viewer = await login(t, seededEmail("a", "viewer"));
    expect((await get(viewer, "/overview")).body.fleet).not.toBeNull();
  });
});
