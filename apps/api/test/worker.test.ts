import { Test } from "@nestjs/testing";
import { eventOutbox, idempotencyKeys } from "@vms/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DomainEventsConsumer } from "../src/worker/domain-events.consumer";
import { HousekeepingService } from "../src/worker/housekeeping.service";
import { OutboxRelayService } from "../src/worker/outbox-relay.service";
import { WorkerModule } from "../src/worker/worker.module";
import { API, bearer, createTestApp, login, seededEmail, type TestApp } from "./helpers";

describe("outbox relay and domain events", () => {
  let t: TestApp;
  let worker: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>["compile"]>>;
  beforeAll(async () => {
    t = await createTestApp();
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await worker.init();
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
  });

  it("writes an event in the same transaction as the change and publishes it once", async () => {
    const admin = await login(t, seededEmail("a", "admin"));
    const created = await t
      .http()
      .post(`${API}/users`)
      .set(bearer(admin))
      .send({ name: "Event Source", email: `event-${Date.now()}@a.test`, roleKey: "viewer", scopeType: "tenant" });
    expect(created.status).toBe(201);

    const rows = await t.owner.select().from(eventOutbox).where(eq(eventOutbox.aggregateId, created.body.membershipId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "user.invited", publishedAt: null });
    expect(rows[0]!.correlationId).toBeTruthy();

    const relay = worker.get(OutboxRelayService);
    let published = 0;
    while ((await t.owner.select().from(eventOutbox).where(eq(eventOutbox.id, rows[0]!.id)))[0]!.publishedAt === null) {
      published += await relay.publishBatch();
    }
    expect(published).toBeGreaterThan(0);
    const job = await relay.queueHandle.getJob(rows[0]!.id);
    expect(job?.data).toMatchObject({ eventId: rows[0]!.id, type: "user.invited", aggregate: { type: "membership", id: created.body.membershipId } });

    // Consumers are idempotent: processing the same job twice records it once.
    const consumer = worker.get(DomainEventsConsumer);
    let calls = 0;
    consumer.register({ consumer: `test-${Date.now()}`, handles: (type) => type === "user.invited", handle: async () => void calls++ });
    await consumer.process(job!);
    await consumer.process(job!);
    expect(calls).toBe(1);
  });

  it("purges expired idempotency records", async () => {
    await t.owner.insert(idempotencyKeys).values({
      userId: "01a00000-0000-7000-8000-000000000001",
      key: `expired-${Date.now()}`,
      method: "POST",
      path: "/x",
      requestHash: "h",
      status: "completed",
      expiresAt: sql`now() - interval '1 minute'` as unknown as Date,
    });
    const result = await worker.get(HousekeepingService).runOnce();
    expect(result.idempotencyKeys).toBeGreaterThanOrEqual(1);
  });
});
