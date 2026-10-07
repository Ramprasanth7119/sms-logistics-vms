import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { eventOutbox } from "@vms/db";
import { Queue } from "bullmq";
import { asc, inArray, isNull, sql } from "drizzle-orm";
import { RedisService } from "../infra/redis/redis.service";
import { DOMAIN_EVENTS_QUEUE, type DomainEventEnvelope } from "../modules/events/events.service";
import { WorkerDatabase } from "./worker-database";

const BATCH_SIZE = 100;
const IDLE_DELAY_MS = 1000;

/**
 * Publishes committed outbox rows to the domain-events queue. Uses FOR UPDATE SKIP LOCKED so
 * several worker replicas can run concurrently. Job ids equal event ids, so a crash between
 * publish and mark-as-published cannot create duplicate jobs.
 */
@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelayService.name);
  private readonly queue: Queue<DomainEventEnvelope>;
  private running = false;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly db: WorkerDatabase,
    redis: RedisService,
  ) {
    this.queue = new Queue(DOMAIN_EVENTS_QUEUE, {
      connection: redis.createQueueConnection(),
      prefix: "vms:bull",
      defaultJobOptions: { attempts: 10, backoff: { type: "exponential", delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000 },
    });
  }

  onApplicationBootstrap(): void {
    if (process.env.OUTBOX_RELAY_DISABLED === "true") return;
    this.running = true;
    this.loop = this.run();
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    await this.loop;
    await this.queue.close();
  }

  /** Publish one batch. Returns the number of events published. */
  async publishBatch(): Promise<number> {
    return this.db.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(eventOutbox)
        .where(isNull(eventOutbox.publishedAt))
        .orderBy(asc(eventOutbox.recordedAt))
        .limit(BATCH_SIZE)
        .for("update", { skipLocked: true });
      if (rows.length === 0) return 0;

      await this.queue.addBulk(
        rows.map((r) => ({
          name: r.type,
          data: {
            eventId: r.id,
            type: r.type,
            version: r.schemaVersion,
            tenantId: r.tenantId,
            vendorId: r.vendorId,
            aggregate: { type: r.aggregateType, id: r.aggregateId },
            occurredAt: r.occurredAt.toISOString(),
            recordedAt: r.recordedAt.toISOString(),
            actorId: r.actorId,
            correlationId: r.correlationId,
            causationId: r.causationId,
            payload: r.payload as Record<string, unknown>,
          },
          opts: { jobId: r.id },
        })),
      );
      await tx
        .update(eventOutbox)
        .set({ publishedAt: new Date(), attempts: sql`${eventOutbox.attempts} + 1` })
        .where(inArray(eventOutbox.id, rows.map((r) => r.id)));
      return rows.length;
    });
  }

  get queueHandle(): Queue<DomainEventEnvelope> {
    return this.queue;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        const published = await this.publishBatch();
        if (published === 0) await sleep(IDLE_DELAY_MS);
      } catch (err) {
        this.logger.error({ err }, "Outbox relay failed; retrying");
        await sleep(IDLE_DELAY_MS * 5);
      }
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

