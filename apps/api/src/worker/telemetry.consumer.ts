import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { type Job, Worker } from "bullmq";
import { sql } from "drizzle-orm";
import { runAsSystem } from "../common/context/system-context";
import { DatabaseService } from "../infra/database/database.service";
import { RedisService } from "../infra/redis/redis.service";
import { EventsService } from "../modules/events/events.service";
import { LiveBus } from "../modules/tracking/live-bus.service";
import { TELEMETRY_QUEUE, type TelemetryJob, TelemetryProcessor } from "../modules/tracking/telemetry.service";
import { WorkerDatabase } from "./worker-database";

/** Processes queued GPS positions (see TelemetryProcessor). */
@Injectable()
export class TelemetryConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TelemetryConsumer.name);
  private worker: Worker<TelemetryJob> | null = null;

  constructor(
    private readonly processor: TelemetryProcessor,
    private readonly redis: RedisService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.TELEMETRY_CONSUMER_DISABLED === "true") return;
    this.worker = new Worker<TelemetryJob>(TELEMETRY_QUEUE, (job: Job<TelemetryJob>) => this.processor.process(job.data), {
      connection: this.redis.createQueueConnection(),
      prefix: "vms:bull",
      concurrency: 4,
    });
    this.worker.on("failed", (job, err) => this.logger.error({ err, jobId: job?.id }, "Telemetry batch failed"));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}

const CONNECTIVITY_INTERVAL_MS = 60_000;
const PARTITION_INTERVAL_MS = 6 * 3600_000;

/**
 * GPS health over time: marks vehicles stale / offline when positions stop (per-tenant
 * thresholds), publishes gps.device_offline events and live updates, and keeps the monthly
 * telemetry partitions ahead of time (dropping those past the retention period).
 */
@Injectable()
export class ConnectivityMonitor implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ConnectivityMonitor.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly workerDb: WorkerDatabase,
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly live: LiveBus,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.HOUSEKEEPING_DISABLED === "true") return;
    const safe = (name: string, fn: () => Promise<unknown>) => () => void fn().catch((err) => this.logger.error({ err }, `${name} failed`));
    this.timers.push(setInterval(safe("Connectivity check", () => this.checkConnectivity()), CONNECTIVITY_INTERVAL_MS));
    this.timers.push(setInterval(safe("Unbilled refills", () => this.flagUnbilledRefills()), CONNECTIVITY_INTERVAL_MS));
    this.timers.push(setInterval(safe("Partition maintenance", () => this.maintainPartitions()), PARTITION_INTERVAL_MS));
    void safe("Partition maintenance", () => this.maintainPartitions())();
  }

  onApplicationShutdown(): void {
    this.timers.forEach((t) => clearInterval(t));
  }

  async checkConnectivity(): Promise<number> {
    const changed = await this.workerDb.db.execute<{ tenant_id: string; vendor_id: string; vehicle_id: string; connectivity: "online" | "stale" | "offline"; last_at: Date }>(
      sql`select * from gps_update_connectivity()`,
    );
    for (const row of changed.rows) {
      if (row.connectivity === "offline") {
        await runAsSystem(row.tenant_id, "GPS", () =>
          this.db.tx((tx) =>
            this.events.emit(tx, {
              type: "gps.device_offline",
              aggregateType: "vehicle",
              aggregateId: row.vehicle_id,
              vendorId: row.vendor_id,
              payload: { vehicleId: row.vehicle_id, lastAt: new Date(row.last_at).toISOString() },
            }),
          ),
        );
      }
      await this.live.publish({ tenantId: row.tenant_id, vendorId: row.vendor_id, message: { type: "connectivity", vehicleId: row.vehicle_id, connectivity: row.connectivity } });
    }
    return changed.rows.length;
  }

  /** Sensor refills still without a bill after 6 hours become anomalies. */
  async flagUnbilledRefills(): Promise<void> {
    await this.workerDb.db.execute(sql`select fuel_flag_unbilled_refills()`);
  }

  async maintainPartitions(): Promise<void> {
    const keep = Number(process.env.TELEMETRY_RETENTION_MONTHS ?? 13);
    await this.workerDb.db.execute(sql`select telemetry_ensure_partitions(3)`);
    await this.workerDb.db.execute(sql`select telemetry_drop_partitions(${keep})`);
  }
}
