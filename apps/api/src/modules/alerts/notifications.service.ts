import { Inject, Injectable } from "@nestjs/common";
import type { ChannelSettings, DeliveryItem, InboxItem, NotificationSettings, Page, TargetItem } from "@vms/contracts";
import { notificationChannels, notificationDeliveries, notificationTargets, tenants, type Transaction, vehicles, vendors } from "@vms/db";
import { uuidv7 } from "@vms/domain";
import { and, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { createHmac } from "node:crypto";
import type { AuthContext } from "../../common/context/request-context";
import { decryptSecret, encryptSecret, safeEqual } from "../../common/crypto";
import { Errors } from "../../common/errors";
import { assertVersion, found } from "../../common/query";
import { ENV, type Env } from "../../config/env";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { deliveryItems } from "./alerts.service";
import { EmailProvider, type NotificationProvider, TelegramProvider, WhatsAppProvider } from "./providers";

type ExternalChannel = "email" | "telegram" | "whatsapp";
const EXTERNAL: ExternalChannel[] = ["email", "telegram", "whatsapp"];

/** Checks an address against its channel: email, E.164 phone, Telegram chat id or @channel. */
export function validAddress(channel: ExternalChannel, address: string): boolean {
  if (channel === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
  if (channel === "whatsapp") return /^\+[1-9]\d{7,14}$/.test(address);
  return /^(-?\d{5,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/.test(address);
}

@Injectable()
export class NotificationsService {
  private readonly providers: Record<ExternalChannel, NotificationProvider>;

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
    email: EmailProvider,
    telegram: TelegramProvider,
    whatsapp: WhatsAppProvider,
  ) {
    this.providers = { email, telegram, whatsapp };
  }

  // ── channels ──

  channels(): Promise<ChannelSettings[]> {
    return this.db.tx(async (tx) => {
      const rows = await tx.select().from(notificationChannels);
      return EXTERNAL.map((channel) => {
        const r = rows.find((x) => x.channel === channel);
        return {
          channel,
          // Email works out of the box (the platform's mail service); the others need set-up.
          enabled: r ? r.enabled : channel === "email",
          configured: channel === "email" ? true : !!r?.secret || (r?.config as { provider?: string } | undefined)?.provider === "mock",
          config: (r?.config as Record<string, unknown>) ?? {},
          lastTestAt: r?.lastTestAt?.toISOString() ?? null,
          lastError: r?.lastError ?? null,
          version: r?.version ?? null,
        };
      });
    });
  }

  async updateChannel(actor: AuthContext, channel: ExternalChannel, input: { enabled: boolean; config: Record<string, unknown>; secret?: string }): Promise<ChannelSettings> {
    if (channel === "telegram" && input.secret && !/^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(input.secret)) throw Errors.validation([{ path: "secret", message: "That does not look like a Telegram bot token (123456:ABC…)" }]);
    if (channel === "whatsapp" && input.config.provider === "meta" && !input.config.phoneNumberId) throw Errors.validation([{ path: "config.phoneNumberId", message: "Enter the WhatsApp phone number id" }]);
    await this.db.tx(async (tx) => {
      const existing = (await tx.select().from(notificationChannels).where(eq(notificationChannels.channel, channel)))[0];
      const secret = input.secret ? encryptSecret(input.secret, this.env.DATA_ENCRYPTION_KEY) : (existing?.secret ?? null);
      if (existing) {
        await tx
          .update(notificationChannels)
          .set({ enabled: input.enabled, config: input.config, secret, lastError: null, updatedBy: actor.userId, version: sql`${notificationChannels.version} + 1` })
          .where(eq(notificationChannels.id, existing.id));
      } else {
        await tx.insert(notificationChannels).values({ id: uuidv7(), tenantId: actor.tenantId!, channel, enabled: input.enabled, config: input.config, secret, createdBy: actor.userId, updatedBy: actor.userId });
      }
      await this.audit.record(tx, { action: "notification.channel_updated", entityType: "notification_channel", entityId: actor.tenantId!, after: { channel, enabled: input.enabled, config: input.config, secretChanged: !!input.secret } });
    });
    return (await this.channels()).find((c) => c.channel === channel)!;
  }

  /** Send a test message now, through the real provider, and record it in the delivery log. */
  async testChannel(actor: AuthContext, channel: ExternalChannel, address: string): Promise<{ ok: boolean; error: string | null }> {
    if (!validAddress(channel, address)) throw Errors.validation([{ path: "address", message: channel === "telegram" ? "Enter a chat id (e.g. -1001234567890) or @channel" : channel === "whatsapp" ? "Enter the number with country code, e.g. +919876543210" : "Enter an email address" }]);
    const setup = await this.db.tx(async (tx) => (await tx.select().from(notificationChannels).where(eq(notificationChannels.channel, channel)))[0]);
    let error: string | null = null;
    let result: { provider: string; messageId: string | null } | null = null;
    try {
      result = await this.providers[channel].send(
        { address, title: "VMS test message", body: `Alerts from VMS will arrive here. Sent by ${actor.userName}.`, severity: "info", link: `${this.env.WEB_APP_URL}/alerts/` },
        { config: (setup?.config as Record<string, unknown>) ?? {}, secret: setup?.secret ? decryptSecret(setup.secret, this.env.DATA_ENCRYPTION_KEY) : null },
      );
    } catch (err) {
      error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    }
    await this.db.tx(async (tx) => {
      const now = new Date();
      await tx.insert(notificationDeliveries).values({
        id: uuidv7(),
        tenantId: actor.tenantId!,
        kind: "test",
        channel,
        userId: actor.userId,
        address,
        title: "VMS test message",
        body: "Test",
        severity: "info",
        status: error ? "failed" : "sent",
        attempts: 1,
        provider: result?.provider ?? channel,
        providerMessageId: result?.messageId ?? null,
        error,
        sentAt: error ? null : now,
      });
      if (setup) await tx.update(notificationChannels).set({ lastTestAt: now, lastError: error }).where(eq(notificationChannels.id, setup.id));
    });
    return { ok: !error, error };
  }

  // ── targets ──

  listTargets(): Promise<TargetItem[]> {
    return this.db.tx(async (tx) => this.targetItems(tx, await tx.select().from(notificationTargets).orderBy(notificationTargets.channel, notificationTargets.name)));
  }

  async createTarget(actor: AuthContext, input: { channel: ExternalChannel; name: string; address: string; vendorId?: string | null; vehicleId?: string | null; minSeverity: string; enabled: boolean }): Promise<TargetItem> {
    if (!validAddress(input.channel, input.address)) throw Errors.validation([{ path: "address", message: "Check the address for this channel" }]);
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const vendorId = await this.scopeVendor(tx, input.vendorId ?? null, input.vehicleId ?? null);
      if (actor.scope !== "tenant" && (!vendorId || !actor.vendorIds.includes(vendorId))) throw Errors.forbidden("You can add destinations only for your own vendors.");
      await tx.insert(notificationTargets).values({ id, tenantId: actor.tenantId!, channel: input.channel, name: input.name, address: input.address, vendorId, vehicleId: input.vehicleId ?? null, minSeverity: input.minSeverity, enabled: input.enabled, createdBy: actor.userId, updatedBy: actor.userId });
      await this.audit.record(tx, { action: "notification.target_created", entityType: "notification_target", entityId: id, after: { channel: input.channel, name: input.name, vendorId, vehicleId: input.vehicleId ?? null } });
    });
    return (await this.listTargets()).find((t) => t.id === id)!;
  }

  async updateTarget(actor: AuthContext, id: string, input: Partial<{ channel: ExternalChannel; name: string; address: string; vendorId: string | null; vehicleId: string | null; minSeverity: string; enabled: boolean }> & { version: number }): Promise<TargetItem> {
    await this.db.tx(async (tx) => {
      const t = found((await tx.select().from(notificationTargets).where(eq(notificationTargets.id, id)).for("update"))[0], "Destination");
      assertVersion(t, input.version);
      const channel = input.channel ?? (t.channel as ExternalChannel);
      const address = input.address ?? t.address;
      if (!validAddress(channel, address)) throw Errors.validation([{ path: "address", message: "Check the address for this channel" }]);
      const scopeChanged = input.vendorId !== undefined || input.vehicleId !== undefined;
      const vehicleId = input.vehicleId !== undefined ? input.vehicleId : t.vehicleId;
      const vendorId = scopeChanged ? await this.scopeVendor(tx, input.vendorId !== undefined ? input.vendorId : t.vendorId, vehicleId) : t.vendorId;
      await tx
        .update(notificationTargets)
        .set({ channel, address, name: input.name ?? t.name, vendorId, vehicleId, minSeverity: input.minSeverity ?? t.minSeverity, enabled: input.enabled ?? t.enabled, updatedBy: actor.userId, version: sql`${notificationTargets.version} + 1` })
        .where(eq(notificationTargets.id, id));
      await this.audit.record(tx, { action: "notification.target_updated", entityType: "notification_target", entityId: id });
    });
    return (await this.listTargets()).find((t) => t.id === id)!;
  }

  async removeTarget(actor: AuthContext, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      found((await tx.select().from(notificationTargets).where(eq(notificationTargets.id, id)))[0], "Destination");
      await tx.delete(notificationTargets).where(eq(notificationTargets.id, id));
      await this.audit.record(tx, { action: "notification.target_removed", entityType: "notification_target", entityId: id });
    });
  }

  private async scopeVendor(tx: Transaction, vendorId: string | null, vehicleId: string | null): Promise<string | null> {
    if (!vehicleId) return vendorId;
    const v = found((await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, vehicleId)))[0], "Vehicle");
    return v.vendorId;
  }

  private async targetItems(tx: Transaction, rows: (typeof notificationTargets.$inferSelect)[]): Promise<TargetItem[]> {
    const vendorIds = [...new Set(rows.map((r) => r.vendorId).filter((v): v is string => !!v))];
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId).filter((v): v is string => !!v))];
    const vendorRows = vendorIds.length ? await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, vendorIds)) : [];
    const vehicleRows = vehicleIds.length ? await tx.select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, vehicleIds)) : [];
    return rows.map((r) => ({
      id: r.id,
      channel: r.channel as ExternalChannel,
      name: r.name,
      address: r.address,
      vendor: vendorRows.find((v) => v.id === r.vendorId) ?? null,
      vehicle: vehicleRows.find((v) => v.id === r.vehicleId) ?? null,
      minSeverity: r.minSeverity as TargetItem["minSeverity"],
      enabled: r.enabled,
      version: r.version,
    }));
  }

  // ── delivery log and settings ──

  deliveries(q: { status?: string; channel?: string; alertId?: string; cursor?: string; limit: number }): Promise<Page<DeliveryItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (q.status === "problem") filters.push(inArray(notificationDeliveries.status, ["failed", "retrying", "skipped"]));
      else if (q.status) filters.push(eq(notificationDeliveries.status, q.status));
      if (q.channel) filters.push(eq(notificationDeliveries.channel, q.channel));
      else filters.push(sql`${notificationDeliveries.channel} <> 'in_app'`);
      if (q.alertId) filters.push(eq(notificationDeliveries.alertId, q.alertId));
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        filters.push(sql`(${notificationDeliveries.createdAt}, ${notificationDeliveries.id}) < (${at}::timestamptz, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(notificationDeliveries)
        .where(and(...filters))
        .orderBy(desc(notificationDeliveries.createdAt), desc(notificationDeliveries.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await deliveryItems(tx, page), nextCursor: rows.length > q.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null };
    });
  }

  settings(actor: AuthContext): Promise<NotificationSettings> {
    return this.db.tx(async (tx) => {
      const [t] = await tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, actor.tenantId!));
      const n = (t?.settings as { notifications?: Partial<NotificationSettings> } | null)?.notifications;
      return { quietHours: n?.quietHours ?? null };
    });
  }

  async updateSettings(actor: AuthContext, input: NotificationSettings): Promise<NotificationSettings> {
    await this.db.tx(async (tx) => {
      await tx
        .update(tenants)
        .set({ settings: sql`jsonb_set(coalesce(${tenants.settings}, '{}'::jsonb), '{notifications}', coalesce(${tenants.settings} -> 'notifications', '{}'::jsonb) || ${JSON.stringify({ quietHours: input.quietHours })}::jsonb)` })
        .where(eq(tenants.id, actor.tenantId!));
      await this.audit.record(tx, { action: "notification.settings_updated", entityType: "tenant", entityId: actor.tenantId!, after: input });
    });
    return this.settings(actor);
  }

  // ── inbox (in-app notifications of the signed-in user) ──

  inbox(actor: AuthContext, q: { unread?: boolean; limit: number }): Promise<{ items: InboxItem[]; unread: number }> {
    return this.db.tx(async (tx) => {
      const mine = and(eq(notificationDeliveries.userId, actor.userId), eq(notificationDeliveries.channel, "in_app"));
      const rows = await tx
        .select()
        .from(notificationDeliveries)
        .where(q.unread ? and(mine, isNull(notificationDeliveries.readAt)) : mine)
        .orderBy(desc(notificationDeliveries.createdAt))
        .limit(q.limit);
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(notificationDeliveries).where(and(mine, isNull(notificationDeliveries.readAt)))) as [{ n: number }];
      return {
        items: rows.map((r) => ({ id: r.id, alertId: r.alertId, title: r.title, body: r.body, severity: r.severity as InboxItem["severity"], read: !!r.readAt, createdAt: r.createdAt.toISOString() })),
        unread: n,
      };
    });
  }

  markRead(actor: AuthContext, input: { ids?: string[]; all?: boolean }): Promise<{ unread: number }> {
    return this.db.tx(async (tx) => {
      const mine = and(eq(notificationDeliveries.userId, actor.userId), eq(notificationDeliveries.channel, "in_app"), isNull(notificationDeliveries.readAt));
      if (input.all) await tx.update(notificationDeliveries).set({ readAt: new Date() }).where(mine);
      else if (input.ids?.length) await tx.update(notificationDeliveries).set({ readAt: new Date() }).where(and(mine, inArray(notificationDeliveries.id, input.ids)));
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(notificationDeliveries).where(mine)) as [{ n: number }];
      return { unread: n };
    });
  }

  // ── WhatsApp status webhook ──

  /** Meta's subscription check: echo the challenge when the verify token matches. */
  verifyWhatsApp(mode: string | undefined, token: string | undefined, challenge: string | undefined): string {
    if (mode !== "subscribe" || !this.env.WHATSAPP_VERIFY_TOKEN || !token || !safeEqual(token, this.env.WHATSAPP_VERIFY_TOKEN)) throw Errors.forbidden("Verification failed");
    return challenge ?? "";
  }

  /** Delivery / read / failure receipts (signed with the app secret). */
  async whatsAppStatus(signature: string | undefined, rawBody: Buffer | undefined, body: unknown): Promise<{ updated: number }> {
    const secret = this.env.WHATSAPP_APP_SECRET;
    if (!secret) throw Errors.forbidden("WhatsApp webhooks are not configured");
    const expected = `sha256=${createHmac("sha256", secret).update(rawBody ?? Buffer.alloc(0)).digest("hex")}`;
    if (!signature || !safeEqual(signature, expected)) throw Errors.unauthenticated("Invalid signature");
    const statuses = ((body as { entry?: { changes?: { value?: { statuses?: { id: string; status: string; errors?: { title?: string; message?: string }[] }[] } }[] }[] }).entry ?? [])
      .flatMap((e) => e.changes ?? [])
      .flatMap((c) => c.value?.statuses ?? []);
    let updated = 0;
    await this.db.global(async (tx) => {
      for (const s of statuses) {
        const err = s.errors?.map((e) => e.message ?? e.title).join("; ") ?? null;
        const r = await tx.execute<{ ok: boolean }>(sql`select notification_provider_status('whatsapp', ${s.id}, ${s.status}, ${err}) as ok`);
        if (r.rows[0]?.ok) updated += 1;
      }
    });
    return { updated };
  }
}
