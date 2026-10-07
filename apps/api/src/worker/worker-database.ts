import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createDb, createPool, type Database } from "@vms/db";
import type { Pool } from "pg";
import { ENV, type Env } from "../config/env";

/** Connection for background workers (vms_worker role: narrow grants, explicit policies). */
@Injectable()
export class WorkerDatabase implements OnModuleDestroy {
  readonly pool: Pool;
  readonly db: Database;

  constructor(@Inject(ENV) env: Env) {
    if (!env.DATABASE_WORKER_URL) throw new Error("DATABASE_WORKER_URL is required for the worker");
    this.pool = createPool({ connectionString: env.DATABASE_WORKER_URL, max: 5, applicationName: "vms-worker" });
    this.db = createDb(this.pool);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
