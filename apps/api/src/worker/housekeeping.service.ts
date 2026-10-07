import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { idempotencyKeys, otpChallenges, passwordTokens, refreshTokens } from "@vms/db";
import { lt, sql } from "drizzle-orm";
import { WorkerDatabase } from "./worker-database";

const INTERVAL_MS = 60 * 60 * 1000;

/** Purges expired short-lived security artefacts. Runs hourly; safe to run on every replica. */
@Injectable()
export class HousekeepingService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(HousekeepingService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: WorkerDatabase) {}

  onApplicationBootstrap(): void {
    if (process.env.HOUSEKEEPING_DISABLED === "true") return;
    this.timer = setInterval(() => void this.runOnce().catch((err) => this.logger.error({ err }, "Housekeeping failed")), INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<Record<string, number>> {
    const dayAgo = sql`now() - interval '1 day'`;
    const result: Record<string, number> = {};
    await this.db.db.transaction(async (tx) => {
      result.otpChallenges = (await tx.delete(otpChallenges).where(lt(otpChallenges.expiresAt, dayAgo)).returning({ id: otpChallenges.id })).length;
      result.passwordTokens = (await tx.delete(passwordTokens).where(lt(passwordTokens.expiresAt, dayAgo)).returning({ id: passwordTokens.id })).length;
      result.refreshTokens = (await tx.delete(refreshTokens).where(lt(refreshTokens.expiresAt, dayAgo)).returning({ id: refreshTokens.id })).length;
      result.idempotencyKeys = (await tx.delete(idempotencyKeys).where(lt(idempotencyKeys.expiresAt, sql`now()`)).returning({ key: idempotencyKeys.key })).length;
    });
    // Offline sync: compact the change log; drop deletions and mutation records after 90 days.
    const compacted = await this.db.db.execute<{ n: number }>(sql`select sync_compact(interval '90 days') as n`);
    result.syncChanges = Number(compacted.rows[0]?.n ?? 0);
    this.logger.log(result, "Housekeeping complete");
    return result;
  }
}
