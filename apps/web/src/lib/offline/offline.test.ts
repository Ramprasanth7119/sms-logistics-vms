import type { DocumentItem, DriverDetail, MeResponse, SyncChange, SyncMutation, SyncMutationResult, VehicleDetail } from "@vms/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAccessToken } from "@/lib/api/client";
import type { OutboxItem } from "./db";
import { backoffMs, nextBatch, SyncEngine, useSyncStatus } from "./engine";
import { hasPayment, resolveLocal } from "./local-api";
import { applyOutbox, buildSnapshot, derive } from "./model";

// ── fixtures ──

const VENDOR = { id: "00000000-0000-7000-8000-00000000000a", name: "MRF" };
const TODAY = "2026-10-08";

function vehicle(id: string, over: Partial<VehicleDetail> = {}): VehicleDetail {
  return {
    id,
    registrationNumber: `TN01AB${id.slice(-4)}`,
    vehicleType: "hcv",
    make: "Tata",
    model: "Signa",
    vendor: VENDOR,
    branch: null,
    driver: null,
    lifecycleStatus: "active",
    operationalStatus: "available",
    displayStatus: "available",
    odometerKm: "1000.0",
    hasGps: true,
    hasFuelSensor: false,
    documentAlerts: { expired: 0, expiringSoon: 0, missing: 0 },
    notes: null,
    version: 1,
    ...over,
  } as VehicleDetail;
}

function driver(id: string, over: Partial<DriverDetail> = {}): DriverDetail {
  return {
    id,
    code: `D-${id.slice(-3)}`,
    name: `Driver ${id.slice(-3)}`,
    phone: "+919800000000",
    vendor: VENDOR,
    branch: null,
    status: "active",
    licenseNumber: "TN0120200001",
    licenseExpiry: "2030-01-01",
    licenseStatus: "valid",
    vehicle: null,
    hasAppAccess: false,
    performanceScore: null,
    version: 1,
    ...over,
  } as DriverDetail;
}

function doc(id: string, ownerId: string, over: Partial<DocumentItem> = {}): DocumentItem {
  return {
    id,
    ownerType: "vehicle",
    ownerId,
    ownerLabel: "TN01AB0001",
    docType: "insurance",
    number: "POL-1",
    issuedOn: null,
    expiresOn: "2027-01-01",
    expiryStatus: "valid",
    daysToExpiry: 0,
    issuingAuthority: null,
    file: null,
    notes: null,
    current: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    ...over,
  };
}

const V1 = "00000000-0000-7000-8000-000000000001";
const V2 = "00000000-0000-7000-8000-000000000002";
const D1 = "00000000-0000-7000-8000-000000000101";
const D2 = "00000000-0000-7000-8000-000000000102";
const DOC1 = "00000000-0000-7000-8000-000000000201";

let seq = 0;
function item(over: Partial<OutboxItem> & Pick<OutboxItem, "command" | "entityId">): OutboxItem {
  seq += 1;
  return {
    seq,
    mutationId: `m-${seq}`,
    entity: "vehicle",
    chainKey: over.entityId,
    payload: {},
    occurredAt: "2026-10-08T10:00:00.000Z",
    label: "change",
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
    ...over,
  };
}

// ── pure logic ──

describe("queued changes shown as applied", () => {
  it("merges a vehicle edit but keeps the server version", () => {
    const s = buildSnapshot([{ entity: "vehicle", id: V1, record: vehicle(V1) as never }]);
    applyOutbox(s, [item({ command: "vehicle.update", entityId: V1, payload: { notes: "offline", registrationNumber: "tn 01 ab 9999", version: 1 } })]);
    expect(s.vehicle.get(V1)).toMatchObject({ notes: "offline", registrationNumber: "TN01AB9999", version: 1 });
  });

  it("moves a driver between vehicles like the server does", () => {
    const s = buildSnapshot([
      { entity: "vehicle", id: V1, record: vehicle(V1, { driver: { id: D1, name: "Driver 101" }, operationalStatus: "assigned" }) as never },
      { entity: "vehicle", id: V2, record: vehicle(V2) as never },
      { entity: "driver", id: D1, record: driver(D1, { vehicle: { id: V1, registrationNumber: "TN01AB0001" } }) as never },
    ]);
    applyOutbox(s, [item({ command: "vehicle.assignDriver", entityId: V2, payload: { driverId: D1 } })]);
    expect(s.vehicle.get(V1)).toMatchObject({ driver: null, operationalStatus: "available", displayStatus: "available" });
    expect(s.vehicle.get(V2)).toMatchObject({ driver: { id: D1 }, operationalStatus: "assigned", displayStatus: "assigned" });
    expect(s.driver.get(D1)!.vehicle).toMatchObject({ id: V2 });
  });

  it("does not apply conflicts or rejections", () => {
    const s = buildSnapshot([{ entity: "vehicle", id: V1, record: vehicle(V1) as never }]);
    applyOutbox(s, [item({ command: "vehicle.update", entityId: V1, payload: { notes: "x" }, status: "conflict" })]);
    expect(s.vehicle.get(V1)!.notes).toBeNull();
  });

  it("renews a document: the old version leaves the current list and alerts are recomputed", () => {
    const s = buildSnapshot([
      { entity: "vehicle", id: V1, record: vehicle(V1) as never },
      { entity: "document", id: DOC1, record: doc(DOC1, V1, { expiresOn: "2026-09-30" }) as never },
    ]);
    derive(s, TODAY);
    expect(s.vehicle.get(V1)!.documentAlerts).toMatchObject({ expired: 1, expiringSoon: 0 });

    const renewed = buildSnapshot([
      { entity: "vehicle", id: V1, record: vehicle(V1) as never },
      { entity: "document", id: DOC1, record: doc(DOC1, V1, { expiresOn: "2026-09-30" }) as never },
    ]);
    applyOutbox(renewed, [item({ command: "document.renew", entity: "document", entityId: "new-doc", chainKey: DOC1, payload: { documentId: DOC1, expiresOn: "2026-10-20", version: 1 } })]);
    derive(renewed, TODAY);
    expect(renewed.document.has(DOC1)).toBe(false);
    expect(renewed.document.get("new-doc")).toMatchObject({ current: true, expiryStatus: "expiring_soon", daysToExpiry: 12 });
    expect(renewed.vehicle.get(V1)!.documentAlerts).toMatchObject({ expired: 0, expiringSoon: 1 });
  });
});

describe("what to send next", () => {
  it("sends one change per record, oldest first", () => {
    const a1 = item({ command: "vehicle.update", entityId: V1 });
    const a2 = item({ command: "vehicle.update", entityId: V1 });
    const b1 = item({ command: "vehicle.update", entityId: V2 });
    expect(nextBatch([a2, b1, a1], Date.now()).map((i) => i.seq)).toEqual([a1.seq, b1.seq]);
  });

  it("holds a record's later changes behind a conflict, and changes that are backing off", () => {
    const now = Date.now();
    const a1 = item({ command: "vehicle.update", entityId: V1, status: "conflict" });
    const a2 = item({ command: "vehicle.update", entityId: V1 });
    const b1 = item({ command: "vehicle.update", entityId: V2, nextAttemptAt: now + 10_000 });
    const b2 = item({ command: "vehicle.update", entityId: V2 });
    expect(nextBatch([a1, a2, b1, b2], now)).toEqual([]);
  });

  it("backs off exponentially with jitter, capped at five minutes", () => {
    expect(backoffMs(1, () => 0.5)).toBe(2_000);
    expect(backoffMs(3, () => 0.5)).toBe(8_000);
    expect(backoffMs(20, () => 0.5)).toBe(300_000);
    expect(backoffMs(1, () => 0)).toBe(1_000);
  });
});

describe("the payment filter on the device", () => {
  const trip = (status: string, billing: Record<string, unknown> | null) => ({ status, billing }) as unknown as Parameters<typeof hasPayment>[0];
  const matches = (t: ReturnType<typeof trip>) => ["unbilled", "billed", "part_paid", "overdue", "paid"].filter((p) => hasPayment(t, p));
  it("puts each completed trip under its status, and overdue inside billed", () => {
    expect(matches(trip("completed", null))).toEqual(["unbilled"]);
    expect(matches(trip("completed", { status: "billed", daysLeft: 0 }))).toEqual(["billed"]);
    expect(matches(trip("completed", { status: "billed", daysLeft: -1 }))).toEqual(["billed", "overdue"]);
    expect(matches(trip("completed", { status: "part_paid", daysLeft: 2 }))).toEqual(["billed", "part_paid"]);
    expect(matches(trip("completed", { status: "part_paid", daysLeft: -3 }))).toEqual(["billed", "part_paid", "overdue"]);
    expect(matches(trip("completed", { status: "paid", daysLeft: null }))).toEqual(["paid"]);
    expect(matches(trip("running", null))).toEqual([]);
  });
});

describe("answering requests from the device", () => {
  const s = derive(
    buildSnapshot([
      { entity: "vehicle", id: V1, record: vehicle(V1, { registrationNumber: "TN01AB0002" }) as never },
      { entity: "vehicle", id: V2, record: vehicle(V2, { registrationNumber: "KA05AB0001", lifecycleStatus: "archived", displayStatus: "inactive" }) as never },
      { entity: "driver", id: D1, record: driver(D1, { licenseExpiry: "2026-10-01" }) as never },
      { entity: "driver", id: D2, record: driver(D2) as never },
    ]),
    TODAY,
  );
  const ctx = { today: TODAY, can: () => true };

  it("filters and sorts like the server", () => {
    expect((resolveLocal(s, "/vehicles", {}, ctx) as { items: VehicleDetail[] }).items.map((v) => v.id)).toEqual([V1]);
    expect((resolveLocal(s, "/vehicles", { lifecycle: "archived" }, ctx) as { items: VehicleDetail[] }).items.map((v) => v.id)).toEqual([V2]);
    expect((resolveLocal(s, "/vehicles", { search: "tn 01" }, ctx) as { items: unknown[] }).items).toHaveLength(1);
    expect((resolveLocal(s, "/drivers", { licence: "expired" }, ctx) as { items: DriverDetail[] }).items.map((d) => d.id)).toEqual([D1]);
  });

  it("computes statistics", () => {
    expect(resolveLocal(s, "/drivers/stats", {}, ctx)).toMatchObject({ total: 2, licenceExpired: 1 });
    expect(resolveLocal(s, "/vehicles/stats", {}, ctx)).toMatchObject({ total: 1, byStatus: { available: 1 } });
  });

  it("reports a missing record as not found, and unknown screens as unavailable", () => {
    expect(() => resolveLocal(s, `/vehicles/${D2}`, {}, ctx)).toThrow(/not on this device/);
    expect(() => resolveLocal(s, `/vehicles/${V1}/assignments`, {}, ctx)).toThrow(/not available offline/);
    expect(resolveLocal(s, "/audit-logs", {}, ctx)).toBeUndefined();
  });
});

// ── the engine against a fake server ──

const me = {
  user: { id: "00000000-0000-7000-8000-0000000000f1", name: "Test", email: "t@x", phone: null, mfaEnabled: false, isPlatformAdmin: false },
  tenant: { id: "00000000-0000-7000-8000-0000000000e1", name: "T", slug: "t", countryCode: "IN", currency: "INR", timezone: "Asia/Kolkata" },
  membership: null,
  permissions: ["vehicle.read", "vehicle.update", "driver.read"],
  mfaSetupRequired: false,
  tenants: [],
} as MeResponse;

class FakeServer {
  log: SyncChange[] = [];
  records = new Map<string, VehicleDetail>();
  scopeHash = "scope-1";
  seen = new Map<string, SyncMutationResult>();
  pushes: SyncMutation[][] = [];
  offline = false;

  put(v: VehicleDetail) {
    this.records.set(v.id, v);
    this.log.push({ entity: "vehicle", id: v.id, op: "upsert", record: v });
  }

  handle = async (url: string, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch");
    const u = new URL(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.pathname.endsWith("/sync/pull")) {
      const cursor = Number(u.searchParams.get("cursor"));
      const limit = Number(u.searchParams.get("limit"));
      const changes = this.log.slice(cursor, cursor + limit);
      return json({ changes, cursor: cursor + changes.length, hasMore: cursor + changes.length < this.log.length, scopeHash: this.scopeHash, resync: false });
    }
    if (u.pathname.endsWith("/sync/push")) {
      const { mutations } = JSON.parse(String(init!.body)) as { mutations: SyncMutation[] };
      this.pushes.push(mutations);
      return json({ results: mutations.map((m) => this.apply(m)) });
    }
    return new Response("{}", { status: 404 });
  };

  apply(m: SyncMutation): SyncMutationResult {
    const done = this.seen.get(m.mutationId);
    if (done) return done;
    const current = this.records.get(m.entityId)!;
    let result: SyncMutationResult;
    if (m.payload.version !== current.version) {
      result = { mutationId: m.mutationId, status: "conflict", entity: "vehicle", record: current, problem: { type: "x", title: "Version conflict", status: 409, code: "version_conflict" } };
    } else {
      const next = { ...current, ...(m.payload as object), version: current.version + 1 } as VehicleDetail;
      this.put(next);
      result = { mutationId: m.mutationId, status: "accepted", entity: "vehicle", record: next };
    }
    this.seen.set(m.mutationId, result);
    return result;
  }
}

describe("sync engine", () => {
  let server: FakeServer;
  let engine: SyncEngine;
  let n = 0;

  beforeEach(async () => {
    server = new FakeServer();
    server.put(vehicle(V1));
    server.put(vehicle(V2));
    vi.stubGlobal("fetch", vi.fn((url: string | URL, init?: RequestInit) => server.handle(String(url), init)));
    setAccessToken("token");
    n += 1;
    engine = new SyncEngine(me, null, `test-${n}`);
    await engine.db.open();
    vi.spyOn(engine, "schedule").mockImplementation(() => undefined);
    useSyncStatus.setState({ online: true, ready: false, pending: 0, attention: 0 });
  });

  afterEach(() => {
    engine.stop();
    vi.unstubAllGlobals();
  });

  it("downloads everything, then only what changed", async () => {
    await engine.pull();
    expect(await engine.db.records.count()).toBe(2);
    expect(await engine.db.getMeta("ready")).toBe(true);

    server.put({ ...server.records.get(V1)!, notes: "changed elsewhere", version: 2 });
    await engine.pull();
    expect((await engine.db.records.get(["vehicle", V1]))!.record).toMatchObject({ notes: "changed elsewhere", version: 2 });
    expect(await engine.db.getMeta("cursor")).toBe(3);
  });

  it("starts over when the user's access changes", async () => {
    await engine.pull();
    await engine.db.records.put({ entity: "vehicle", id: "stale", record: {} });
    server.scopeHash = "scope-2";
    await engine.pull();
    expect(await engine.db.records.get(["vehicle", "stale"])).toBeUndefined();
    expect(await engine.db.records.count()).toBe(2);
    expect(await engine.db.getMeta("scopeHash")).toBe("scope-2");
  });

  it("queues edits offline, shows them at once, and sends them in order on reconnect", async () => {
    await engine.pull();
    server.offline = true;
    const first = (await engine.write("PATCH", `/vehicles/${V1}`, { notes: "one", version: 1 }, true)) as VehicleDetail;
    const second = (await engine.write("PATCH", `/vehicles/${V1}`, { odometerKm: "1500.0", version: 1 }, true)) as VehicleDetail;
    expect(first.notes).toBe("one");
    expect(second).toMatchObject({ notes: "one", odometerKm: "1500.0" });
    expect(useSyncStatus.getState().pending).toBe(2);
    expect(await engine.read("/vehicles", {})).toMatchObject({ items: [{ id: V1, notes: "one" }, { id: V2 }] });

    server.offline = false;
    await engine.push();
    // The second edit was rebased on the version the first one produced: no false conflict.
    expect(server.pushes.map((b) => b.length)).toEqual([1, 1]);
    expect(server.records.get(V1)).toMatchObject({ notes: "one", odometerKm: "1500.0", version: 3 });
    expect(await engine.db.outbox.count()).toBe(0);
  });

  it("keeps a conflict for the user, then applies their choice on the new version", async () => {
    await engine.pull();
    await engine.write("PATCH", `/vehicles/${V1}`, { notes: "mine", version: 1 }, true);
    server.put({ ...server.records.get(V1)!, notes: "theirs", version: 2 });
    await engine.push();
    const [conflict] = await engine.db.outbox.toArray();
    expect(conflict).toMatchObject({ status: "conflict", serverRecord: { notes: "theirs", version: 2 } });

    await engine.keepMine(conflict!.seq!);
    await engine.push();
    expect(server.records.get(V1)).toMatchObject({ notes: "mine", version: 3 });
  });

  it("does not queue requests it cannot answer offline", async () => {
    await engine.pull();
    expect(await engine.write("POST", "/vehicles", { registrationNumber: "X" }, true)).toBeUndefined();
    expect(await engine.write("PATCH", `/vehicles/${D2}`, { notes: "x", version: 1 }, true)).toBeUndefined();
  });
});

describe("offline trip actions", () => {
  const T1 = "00000000-0000-7000-8000-000000000301";
  const trip = {
    id: T1,
    code: "TRP-2026-000001",
    status: "dispatched",
    heldFromStatus: null,
    stops: [
      { id: "s0", seq: 0, kind: "pickup", name: "Plant", arrivedAt: null, departedAt: null },
      { id: "s1", seq: 1, kind: "drop", name: "Port", arrivedAt: null, departedAt: null },
    ],
    events: [],
    startedAt: null,
    arrivedAt: null,
    completedAt: null,
  };

  it("routes trip requests to sync commands", async () => {
    const { toCommand } = await import("./commands");
    expect(toCommand("POST", `/trips/${T1}/start`, { version: 3 })).toMatchObject({ command: "trip.action", entityId: T1, payload: { action: "start", version: 3 } });
    expect(toCommand("POST", `/trips/${T1}/stops/${V1}`, { action: "arrive" })).toMatchObject({ command: "trip.stop", payload: { stopId: V1, action: "arrive" } });
    expect(toCommand("POST", `/trips/${T1}/assign`, {})).toBeNull(); // assignment needs the server
  });

  it("shows a start, then an arrival, as the server would", () => {
    const s = buildSnapshot([{ entity: "trip", id: T1, record: trip as never }]);
    applyOutbox(s, [
      item({ command: "trip.action", entity: "trip", entityId: T1, payload: { action: "start", version: 1 }, occurredAt: "2026-10-08T06:00:00.000Z" }),
      item({ command: "trip.action", entity: "trip", entityId: T1, payload: { action: "arrive", version: 1 }, occurredAt: "2026-10-08T08:00:00.000Z" }),
    ]);
    const t = s.trip.get(T1)!;
    expect(t).toMatchObject({ status: "arrived", startedAt: "2026-10-08T06:00:00.000Z", arrivedAt: "2026-10-08T08:00:00.000Z" });
    expect(t.stops[0]!.departedAt).toBe("2026-10-08T06:00:00.000Z");
    expect(t.events.map((e) => e.type)).toEqual(["start", "arrive"]);
  });

  it("leaves an impossible step for the server to refuse", () => {
    const s = buildSnapshot([{ entity: "trip", id: T1, record: trip as never }]);
    applyOutbox(s, [item({ command: "trip.action", entity: "trip", entityId: T1, payload: { action: "complete" } })]);
    expect(s.trip.get(T1)!.status).toBe("dispatched");
  });
});
