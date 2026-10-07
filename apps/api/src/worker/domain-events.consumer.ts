import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { processedEvents } from "@vms/db";
import { type Job, Worker } from "bullmq";
import { RedisService } from "../infra/redis/redis.service";
import { DOMAIN_EVENTS_QUEUE, type DomainEventEnvelope } from "../modules/events/events.service";
import { WorkerDatabase } from "./worker-database";

/** A subscriber to domain events. Later phases register alert, notification and projection handlers. */
export interface DomainEventHandler {
  /** Stable consumer name, used for exactly-once processing bookkeeping. */
  readonly consumer: string;
  handles(type: string): boolean;
  handle(event: DomainEventEnvelope): Promise<void>;
}

/**
 * Dispatches queued domain events to handlers. Delivery is at-least-once; each handler records
 * processed event ids so a redelivered event is skipped.
 */
@Injectable()
export class DomainEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DomainEventsConsumer.name);
  private worker: Worker<DomainEventEnvelope> | null = null;
  private readonly handlers: DomainEventHandler[] = [];

  constructor(
    private readonly db: WorkerDatabase,
    private readonly redis: RedisService,
  ) {
    this.register({
      consumer: "event-log",
      handles: () => true,
      handle: async (event) => {
        this.logger.log({ eventId: event.eventId, type: event.type, tenantId: event.tenantId }, "domain event");
      },
    });
  }

  register(handler: DomainEventHandler): void {
    this.handlers.push(handler);
  }

  onApplicationBootstrap(): void {
    if (process.env.EVENT_CONSUMER_DISABLED === "true") return;
    this.worker = new Worker<DomainEventEnvelope>(DOMAIN_EVENTS_QUEUE, (job) => this.process(job), {
      connection: this.redis.createQueueConnection(),
      prefix: "vms:bull",
      concurrency: 10,
    });
    this.worker.on("failed", (job, err) => this.logger.error({ err, jobId: job?.id }, "Domain event handler failed"));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  async process(job: Job<DomainEventEnvelope>): Promise<void> {
    const event = job.data;
    for (const handler of this.handlers.filter((h) => h.handles(event.type))) {
      await this.db.db.transaction(async (tx) => {
        const fresh = await tx
          .insert(processedEvents)
          .values({ consumer: handler.consumer, eventId: event.eventId })
          .onConflictDoNothing()
          .returning({ eventId: processedEvents.eventId });
        if (fresh.length === 0) return; // already processed
        await handler.handle(event);
      });
    }
  }
}
