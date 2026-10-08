import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { alerts, notificationChannels, notificationDeliveries } from "@vms/db";
import { and, eq, sql } from "drizzle-orm";
import { runAsSystem } from "../common/context/system-context";
import { decryptSecret } from "../common/crypto";
import { ENV, type Env } from "../config/env";
import { DatabaseService } from "../infra/database/database.service";
import { EmailProvider, type NotificationProvider, PermanentDeliveryError, TelegramProvider, WhatsAppProvider } from "../modules/alerts/providers";
import { EventsService } from "../modules/events/events.service";
import { LiveBus } from "../modules/tracking/live-bus.service";
import { WorkerDatabase } from "./worker-database";

export const MAX_DELIVERY_ATTEMPTS = 5;
const DISPATCH_INTERVAL_MS = 2000;

/** 30 s, 1, 2, 4 … minutes between attempts, at most 30 minutes. */
export const retryDelayMs = (attempts: number) => Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));

/**
 * Sends queued notifications (specification 10, "notification reliability"): claims due deliveries
 * across organizations (several workers may run), sends each through its channel's provider and
 * records sent / retrying / failed with the provider's message id and error. In-app deliveries are
 * delivered at once and pushed to the user's open browser tabs.
 */
@Injectable()
export class NotificationDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationDispatcher.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly providers: Record<"email" | "telegram" | "whatsapp", NotificationProvider>;

  constructor(
    private readonly workerDb: WorkerDatabase,
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly live: LiveBus,
    @Inject(ENV) private readonly env: Env,
    email: EmailProvider,
    telegram: TelegramProvider,
    whatsapp: WhatsAppProvider,
  ) {
    this.providers = { email, telegram, whatsapp };
  }

  onApplicationBootstrap(): void {
    if (process.env.HOUSEKEEPING_DISABLED === "true") return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      void this.runOnce()
        .catch((err) => this.logger.error({ err }, "Notification dispatch failed"))
        .finally(() => (this.running = false));
    }, DISPATCH_INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Send everything due now (in batches). */
  async runOnce(batch = 50): Promise<{ sent: number; failed: number; retrying: number }> {
    const totals = { sent: 0, failed: 0, retrying: 0 };
    for (;;) {
      const claimed = await this.workerDb.db.execute<{ id: string; tenant_id: string; channel: string; attempts: number }>(sql`select * from notification_claim(${batch})`);
      for (const row of claimed.rows) {
        const outcome = await runAsSystem(row.tenant_id, "Notifications", () => this.deliver(row.id, row.attempts));
        totals[outcome] += 1;
      }
      if (claimed.rows.length < batch) return totals;
    }
  }

  private async deliver(id: string, attempts: number): Promise<"sent" | "failed" | "retrying"> {
    const d = (await this.db.tx((tx) => tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.id, id))))[0];
    if (!d) return "failed";
    if (d.channel === "in_app") {
      await this.db.tx((tx) => tx.update(notificationDeliveries).set({ status: "delivered", sentAt: new Date(), deliveredAt: new Date(), provider: "in_app", error: null }).where(eq(notificationDeliveries.id, id)));
      await this.live.publish({ tenantId: d.tenantId, vendorId: null, userId: d.userId, message: { type: "notification", id: d.id, alertId: d.alertId, title: d.title, severity: d.severity } });
      return "sent";
    }
    const channel = d.channel as "email" | "telegram" | "whatsapp";
    try {
      const setup = (await this.db.tx((tx) => tx.select().from(notificationChannels).where(and(eq(notificationChannels.tenantId, d.tenantId), eq(notificationChannels.channel, channel)))))[0];
      if (setup && !setup.enabled) throw new PermanentDeliveryError(`${channel} notifications are switched off`);
      const secret = setup?.secret ? decryptSecret(setup.secret, this.env.DATA_ENCRYPTION_KEY) : null;
      const result = await this.providers[channel].send(
        { address: d.address ?? "", title: d.title, body: d.body, severity: d.severity, link: d.alertId ? `${this.env.WEB_APP_URL}/alerts/?id=${d.alertId}` : null },
        { config: (setup?.config as Record<string, unknown>) ?? {}, secret },
      );
      await this.db.tx((tx) =>
        tx
          .update(notificationDeliveries)
          .set({ status: "sent", sentAt: new Date(), provider: result.provider, providerMessageId: result.messageId, error: null })
          .where(eq(notificationDeliveries.id, id)),
      );
      return "sent";
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      const failed = err instanceof PermanentDeliveryError || attempts >= MAX_DELIVERY_ATTEMPTS;
      await this.db.tx(async (tx) => {
        await tx
          .update(notificationDeliveries)
          .set(failed ? { status: "failed", error: message } : { status: "retrying", error: message, nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)) })
          .where(eq(notificationDeliveries.id, id));
        if (failed) {
          const alert = d.alertId ? (await tx.select({ vendorId: alerts.vendorId }).from(alerts).where(eq(alerts.id, d.alertId)))[0] : undefined;
          await this.events.emit(tx, { type: "notification.failed", aggregateType: "notification", aggregateId: id, vendorId: alert?.vendorId ?? null, payload: { deliveryId: id, channel, error: message } });
        }
      });
      this.logger.warn({ deliveryId: id, channel, attempts, err: message }, failed ? "Notification failed" : "Notification will be retried");
      return failed ? "failed" : "retrying";
    }
  }
}
