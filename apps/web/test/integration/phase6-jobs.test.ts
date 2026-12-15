import { randomBytes } from "node:crypto";
import { uuidv7 } from "@vms/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWorld, request, type World } from "./world";

// Before anything reads the (cached) environment.
const CRON_SECRET = randomBytes(24).toString("hex");
process.env.CRON_SECRET = CRON_SECRET;

let world: World;
beforeAll(async () => {
  world = await buildWorld();
});

describe("B6.1 background jobs", () => {
  it("skips a job another server holds the lease for, and runs it once the lease has expired", async () => {
    const { registerJob, runJob } = await import("@/server/core/scheduler");
    let runs = 0;
    registerJob({ name: "test-leased", everyMs: 60_000, run: async () => void runs++ });
    const db = await world.db();
    await db.collection("job_locks").insertOne({ _id: "test-leased:live", lockedUntil: new Date(Date.now() + 60_000), owner: "another-server" } as never);
    expect(await runJob("test-leased")).toBe("skipped");
    expect(runs).toBe(0);
    await db.collection("job_locks").updateOne({ _id: "test-leased:live" } as never, { $set: { lockedUntil: new Date(Date.now() - 1) } });
    expect(await runJob("test-leased")).toBe("ran");
    expect(runs).toBe(1);
    // Released after the run: the next run is not blocked.
    expect(await runJob("test-leased")).toBe("ran");
  });

  it("two runs at the same moment: one runs, the other is skipped", async () => {
    const { registerJob, runJob } = await import("@/server/core/scheduler");
    registerJob({ name: "test-slow", everyMs: 60_000, run: () => new Promise((r) => setTimeout(r, 200)) });
    const outcomes = await Promise.all([runJob("test-slow"), runJob("test-slow")]);
    expect(outcomes.sort()).toEqual(["ran", "skipped"]);
  });

  it("gives each run its time budget as a deadline", async () => {
    const { registerJob, runJob } = await import("@/server/core/scheduler");
    let deadline = 0;
    registerJob({ name: "test-budget", everyMs: 60_000, run: async (_mode, d) => void (deadline = d) });
    const before = Date.now();
    await runJob("test-budget", "live", 1_000);
    expect(deadline - before).toBeGreaterThanOrEqual(1_000);
    expect(deadline - before).toBeLessThan(2_000);
  });

  it("a failing job answers 500 from the cron route without stopping the others", async () => {
    const { registerJob, runJob } = await import("@/server/core/scheduler");
    registerJob({ name: "test-broken", everyMs: 60_000, run: async () => Promise.reject(new Error("boom")) });
    expect(await runJob("test-broken")).toBe("failed");
    const res = await request(null, "POST", "/internal/cron/test-broken", undefined, { "x-cron-secret": CRON_SECRET });
    expect(res.status).toBe(500);
    expect(res.data).toMatchObject({ results: { "test-broken": "failed" }, failed: ["test-broken"] });
    const ok = await request(null, "POST", "/internal/cron/test-budget", undefined, { "x-cron-secret": CRON_SECRET });
    expect([ok.status, ok.data]).toEqual([200, { results: { "test-budget": "ran" } }]);
    expect((await request(null, "POST", "/internal/cron/no-such-job", undefined, { "x-cron-secret": CRON_SECRET })).status).toBe(404);
    expect((await request(null, "POST", "/internal/cron/test-budget", undefined, { "x-cron-secret": "x".repeat(48) })).status).toBe(403);
  });

  it("the telemetry queue stops at the deadline and leaves the rest for the next run", async () => {
    const { drainTelemetryQueue } = await import("@/server/modules/tracking/telemetry.service");
    const db = await world.db();
    const now = new Date();
    await db.collection("telemetry_jobs").insertMany(
      Array.from({ length: 5 }, () => ({ _id: uuidv7(), name: "positions", tenantId: world.tenantA, accountId: uuidv7(), provider: "test", receivedAt: now, positions: [], status: "pending", attempts: 0, runAt: now, lockedAt: null, lastError: null, expireAt: null, createdAt: now })) as never[],
    );
    const { runUnauthenticated } = await import("@/server/core/context");
    expect(await runUnauthenticated(() => drainTelemetryQueue("live", Date.now() - 1), "live")).toBe(0);
    expect(await db.collection("telemetry_jobs").countDocuments({ status: "pending", attempts: 0 })).toBe(5);
    expect(await runUnauthenticated(() => drainTelemetryQueue("live"), "live")).toBe(5);
  });
});

describe("B6.5 overdue invoice alerts", () => {
  it("raises an alert for an overdue open invoice and resolves it once the invoice is paid", async () => {
    const { scanAlerts } = await import("@/server/modules/alerts/jobs");
    const db = await world.db();
    const customerId = uuidv7();
    const invoiceId = uuidv7();
    await db.collection("customers").insertOne({ _id: customerId, tenantId: world.tenantB, name: "Overdue Co", deletedAt: null } as never);
    await db.collection("invoices").insertOne({ _id: invoiceId, tenantId: world.tenantB, customerId, number: "INV-T-1", status: "issued", dueDate: "2026-01-01", total: "1000.00", paid: "0.00", deletedAt: null } as never);
    const open = () => db.collection("alerts").findOne({ tenantId: world.tenantB, fingerprint: `finance_event:invoice:${invoiceId}` });
    await scanAlerts("live", { tenantId: world.tenantB, slow: true });
    expect((await open())?.status).not.toBe("resolved");
    expect((await open())?.title).toContain("INV-T-1");
    await db.collection("invoices").updateOne({ _id: invoiceId } as never, { $set: { status: "paid" } });
    await scanAlerts("live", { tenantId: world.tenantB, slow: true });
    expect(await open()).toMatchObject({ status: "resolved", resolution: "Paid" });
  });
});

describe("B6.4 change log in bulk", () => {
  it("a bulk update of 500 trips reserves its sequence numbers with one counter call and leaves no gaps", async () => {
    const { Collection } = await import("mongodb");
    const { vi } = await import("vitest");
    const { runAsSystem } = await import("@/server/core/context");
    const { col, tx } = await import("@/server/core/mongo");
    const db = await world.db();
    await db.collection("trips").insertMany(
      Array.from({ length: 500 }, (_, i) => ({ _id: uuidv7(), tenantId: world.tenantC, vendorId: null, code: `BULK-${i}`, status: "draft", deletedAt: null, version: 1 })) as never[],
    );
    const counterBefore = (await db.collection("sync_counters").findOne({ _id: world.tenantC } as never))?.seq ?? 0;
    const spy = vi.spyOn(Collection.prototype, "findOneAndUpdate");
    try {
      await runAsSystem(world.tenantC, "test", () => tx(() => col("trips").updateMany({ code: { $regex: "^BULK-" } }, { $set: { notes: "bulk" } })));
      const counterCalls = spy.mock.contexts.filter((c) => (c as { collectionName: string }).collectionName === "sync_counters").length;
      expect(counterCalls).toBe(1);
    } finally {
      spy.mockRestore();
    }
    const rows = await db.collection("sync_change_log").find({ tenantId: world.tenantC, seq: { $gt: counterBefore } }, { sort: { seq: 1 } }).toArray();
    expect(rows).toHaveLength(500);
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 500 }, (_, i) => counterBefore + 1 + i));
    expect(new Set(rows.map((r) => r.entityId)).size).toBe(500);
  });
});
