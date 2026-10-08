import { Test } from "@nestjs/testing";
import { alerts, documents } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AlertScanner } from "../src/worker/alert-scanner";
import { WorkerModule } from "../src/worker/worker.module";
import { fleetApi } from "./fleet-helpers";
import { API, bearer, createTestApp, login, seededEmail, seeds, type Session, type TestApp } from "./helpers";

let t: TestApp;
let worker: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>["compile"]>>;
let admin: Session;
let viewer: Session;
let mrfAdmin: Session;
let milkAdmin: Session;
let fleet: ReturnType<typeof fleetApi>;
let tenantId: string;

const get = (s: Session, path: string) => t.http().get(`${API}${path}`).set(bearer(s));
const post = (s: Session, path: string, body: object = {}) => t.http().post(`${API}${path}`).set(bearer(s)).send(body);
const patch = (s: Session, path: string, body: object) => t.http().patch(`${API}${path}`).set(bearer(s)).send(body);
const put = (s: Session, path: string, body: object) => t.http().put(`${API}${path}`).set(bearer(s)).send(body);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  t = await createTestApp();
  worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  await worker.init();
  [admin, viewer, mrfAdmin, milkAdmin] = (await Promise.all(["admin", "viewer", "mrf.admin", "milk.admin"].map((u) => login(t, seededEmail("b", u))))) as [Session, Session, Session, Session];
  fleet = fleetApi(t, "b");
  tenantId = seeds().b.tenantId;
});
afterAll(async () => {
  await worker.close();
  await t.close();
});

describe("maintenance plans and work orders", () => {
  it("schedules by date and km, completes a work order, posts its cost and moves the next service", async () => {
    const vehicle = await fleet.vehicle(admin);
    const plan = await post(mrfAdmin, "/maintenance/plans", { vehicleId: vehicle.id, name: "Engine oil and filter", intervalDays: 90, intervalKm: 10000, lastDoneOn: day(-95), lastDoneKm: "40000.0" });
    expect(plan.status, JSON.stringify(plan.body)).toBe(201);
    expect(plan.body).toMatchObject({ nextDueOn: day(-5), nextDueKm: "50000.0", dueStatus: "overdue", daysLeft: -5 });
    expect((await post(viewer, "/maintenance/plans", { vehicleId: vehicle.id, name: "x", intervalDays: 30 })).status).toBe(403);
    expect((await post(admin, "/maintenance/plans", { vehicleId: vehicle.id, name: "No interval" })).status).toBe(422);
    expect((await get(milkAdmin, "/maintenance/plans")).body.find((p: { id: string }) => p.id === plan.body.id)).toBeUndefined();

    // The scanner raises a maintenance alert for the overdue plan.
    await worker.get(AlertScanner).runOnce({ tenantId, slow: true });
    const [due] = await t.owner.select().from(alerts).where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, `maintenance_due:${plan.body.id}`)));
    expect(due).toMatchObject({ status: "open", severity: "serious" });

    const wo = await post(mrfAdmin, "/maintenance/work-orders", {
      vehicleId: vehicle.id,
      planId: plan.body.id,
      kind: "preventive",
      title: "Oil change",
      lines: [
        { kind: "part", description: "Engine oil (L)", quantity: "18", unitCost: "340.00" },
        { kind: "part", description: "Oil filter", quantity: "1", unitCost: "650.00" },
        { kind: "labour", description: "Labour", quantity: "1", unitCost: "800.00" },
      ],
      taxAmount: "1360.00",
    });
    expect(wo.status, JSON.stringify(wo.body)).toBe(201);
    expect(wo.body).toMatchObject({ number: expect.stringMatching(/^WO-\d{5}$/), status: "open", partsCost: "6770.00", labourCost: "800.00", total: "8930.00" });
    expect(wo.body.lines).toHaveLength(3);
    expect((await post(mrfAdmin, "/maintenance/work-orders", { vehicleId: vehicle.id, planId: plan.body.id, kind: "preventive", title: "Again" })).status).toBe(409);

    const started = await post(mrfAdmin, `/maintenance/work-orders/${wo.body.id}/action`, { action: "start", version: wo.body.version });
    expect(started.body.status).toBe("in_progress");
    expect((await post(mrfAdmin, `/maintenance/work-orders/${wo.body.id}/action`, { action: "start", version: started.body.version })).status).toBe(409);
    const done = await post(mrfAdmin, `/maintenance/work-orders/${wo.body.id}/action`, { action: "complete", completedOn: day(0), odometerKm: "51200.0", resolution: "Oil and filter changed", version: started.body.version });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: "completed", odometerKm: "51200.0", financeEntryId: expect.any(String) });

    const entry = await get(admin, `/finance/entries/${done.body.financeEntryId}`);
    expect(entry.body).toMatchObject({ kind: "expense", source: "maintenance", status: "posted", total: "8930.00", category: { code: "maintenance" } });
    const after = (await get(admin, `/maintenance/plans?vehicleId=${vehicle.id}`)).body[0];
    expect(after).toMatchObject({ lastDoneOn: day(0), lastDoneKm: "51200.0", nextDueOn: day(90), nextDueKm: "61200.0", dueStatus: "ok" });
    const [cleared] = await t.owner.select().from(alerts).where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, `maintenance_due:${plan.body.id}`)));
    expect(cleared!.status).toBe("resolved");
    expect((await post(mrfAdmin, `/maintenance/work-orders/${wo.body.id}/action`, { action: "cancel", version: done.body.version })).status).toBe(409);
  });

  it("posts corrective work as repairs and keeps a breakdown list", async () => {
    const vehicle = await fleet.vehicle(admin);
    const wo = await post(admin, "/maintenance/work-orders", { vehicleId: vehicle.id, kind: "corrective", priority: "urgent", title: "Clutch failure", lines: [{ kind: "labour", description: "Labour", quantity: "2", unitCost: "1500.00" }] });
    const edited = await patch(admin, `/maintenance/work-orders/${wo.body.id}`, { lines: [{ kind: "part", description: "Clutch plate", quantity: "1", unitCost: "9800.00" }, { kind: "labour", description: "Labour", quantity: "2", unitCost: "1500.00" }], version: wo.body.version });
    expect(edited.body).toMatchObject({ partsCost: "9800.00", labourCost: "3000.00", total: "12800.00" });
    const done = await post(admin, `/maintenance/work-orders/${wo.body.id}/action`, { action: "complete", version: edited.body.version });
    expect((await get(admin, `/finance/entries/${done.body.financeEntryId}`)).body.category.code).toBe("repair");
    const list = await get(admin, `/maintenance/work-orders?vehicleId=${vehicle.id}`);
    expect(list.body.items.map((w: { id: string }) => w.id)).toContain(wo.body.id);
    const summary = await get(admin, "/maintenance/summary");
    expect(summary.body.costTrend).toHaveLength(12);
    expect(Number(summary.body.costTrend.at(-1).corrective)).toBeGreaterThanOrEqual(12800);
  });

  it("tracks tyres by position and their life", async () => {
    const vehicle = await fleet.vehicle(admin);
    const tyre = await post(admin, "/maintenance/components", { vehicleId: vehicle.id, kind: "tyre", position: "FL", serialNumber: "MRF123456", brand: "MRF", installedOn: day(-100), installedKm: "10000.0", cost: "21500.00", treadMm: "9.5" });
    expect(tyre.status, JSON.stringify(tyre.body)).toBe(201);
    expect(tyre.body).toMatchObject({ ageDays: 100, status: "fitted" });
    expect((await post(admin, "/maintenance/components", { vehicleId: vehicle.id, kind: "tyre", position: "FL", serialNumber: "MRF999999", installedOn: day(0) })).status).toBe(409);
    const removed = await patch(admin, `/maintenance/components/${tyre.body.id}`, { condition: "replace", remove: { removedOn: day(0), removedKm: "52000.0" }, version: tyre.body.version });
    expect(removed.body).toMatchObject({ status: "removed", kmRun: 42000, condition: "replace" });
    expect((await post(admin, "/maintenance/components", { vehicleId: vehicle.id, kind: "tyre", position: "FL", serialNumber: "MRF999999", installedOn: day(0) })).status).toBe(201);
  });
});

describe("compliance", () => {
  it("configures reminder days, shows the expiry calendar and sends one reminder per stage", async () => {
    expect((await put(viewer, "/compliance/settings", { reminderDays: [30, 7] })).status).toBe(403);
    const set = await put(admin, "/compliance/settings", { reminderDays: [7, 30, 15, 1, 0, 7] });
    expect(set.body).toEqual({ reminderDays: [30, 15, 7, 1, 0] });

    const vehicle = await fleet.vehicle(admin);
    const docId = uuidv7();
    await t.owner.insert(documents).values({ id: docId, tenantId, vendorId: fleet.vendorId("MRF"), ownerType: "vehicle", ownerId: vehicle.id, docType: "insurance", number: "POL-REM-1", expiresOn: day(12) });
    const cal = await get(admin, "/compliance/calendar?days=30");
    expect(cal.status).toBe(200);
    expect(cal.body.days).toHaveLength(31);
    expect(cal.body.items.find((i: { id: string }) => i.id === docId)).toMatchObject({ daysLeft: 12, docType: "insurance" });
    expect(cal.body.days.find((d: { date: string }) => d.date === day(12)).count).toBeGreaterThan(0);
    expect(cal.body.missing.filter((m: { ownerId: string }) => m.ownerId === vehicle.id).map((m: { docType: string }) => m.docType).sort()).toEqual(["fitness", "puc", "rc"]);

    const scanner = worker.get(AlertScanner);
    await scanner.runOnce({ tenantId, slow: true });
    const fp = (stage: string) => `document_expiry:${docId}:${stage}`;
    const byFp = async (f: string) => (await t.owner.select().from(alerts).where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, f))))[0];
    expect(await byFp(fp("15"))).toMatchObject({ status: "open", severity: "info" });
    // Five days later it is in the 7-day stage: the 15-day reminder gives way.
    await t.owner.update(documents).set({ expiresOn: day(5) }).where(eq(documents.id, docId));
    await scanner.runOnce({ tenantId, slow: true });
    expect(await byFp(fp("7"))).toMatchObject({ status: "open", severity: "warning" });
    expect(await byFp(fp("15"))).toMatchObject({ status: "resolved", resolution: "Next reminder sent" });
  });
});
