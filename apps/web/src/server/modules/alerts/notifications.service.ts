import "server-only";
import { createHmac } from "node:crypto";
import { type ChannelSettings, DELIVERY_STATUSES, type DeliveryItem, type InboxItem, type NotificationSettings, type Page, type TargetItem } from "@vms/contracts";
import { uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { decryptSecret, encryptSecret, safeEqual } from "../../core/crypto";
import { env } from "../../core/env";
import { Errors } from "../../core/errors";
import { afterCommit, col, sys, tx } from "../../core/mongo";
import { assertVersion, found } from "../../core/query";
import { liveBus } from "../tracking/live-bus.service";
import { deliveryItems } from "./alerts.service";
import { providers } from "./providers";
import type { ChannelDoc, DeliveryDoc, TargetDoc } from "./types";

// Port of apps/api/src/modules/alerts/notifications.service.ts.

type ExternalChannel = "email" | "telegram" | "whatsapp";
const EXTERNAL: ExternalChannel[] = ["email", "telegram", "whatsapp"];

/** Checks an address against its channel: email, E.164 phone, Telegram chat id or @channel. */
export function validAddress(channel: ExternalChannel, address: string): boolean {
  if (channel === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
  if (channel === "whatsapp") return /^\+[1-9]\d{7,14}$/.test(address);
  return /^(-?\d{5,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/.test(address);
}

/** Organization-wide destinations are readable by vendor users, but only tenant-scope users change them (old RLS). */
const hiddenFromWrites = (actor: AuthContext, t: { vendorId: string | null }) => actor.scope !== "tenant" && t.vendorId === null;

export class NotificationsService {
  // ── channels ──

  channels(): Promise<ChannelSettings[]> {
    return tx(async () => {
      const rows = await col<ChannelDoc>("notification_channels").find({}).toArray();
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
    await tx(async () => {
      const channels = col<ChannelDoc>("notification_channels");
      const existing = await channels.findOne({ channel });
      const secret = input.secret ? encryptSecret(input.secret, env().DATA_ENCRYPTION_KEY) : (existing?.secret ?? null);
      if (existing) {
        await channels.updateOne({ _id: existing._id }, { $set: { enabled: input.enabled, config: input.config, secret, lastError: null, updatedBy: actor.userId }, $inc: { version: 1 } });
      } else {
        await channels.insertOne({ id: uuidv7(), tenantId: actor.tenantId!, channel, enabled: input.enabled, config: input.config, secret, createdBy: actor.userId, updatedBy: actor.userId });
      }
      await auditService.record({ action: "notification.channel_updated", entityType: "notification_channel", entityId: actor.tenantId!, after: { channel, enabled: input.enabled, config: input.config, secretChanged: !!input.secret } });
    });
    return (await this.channels()).find((c) => c.channel === channel)!;
  }

  /** Send a test message now, through the real provider, and record it in the delivery log. */
  async testChannel(actor: AuthContext, channel: ExternalChannel, address: string): Promise<{ ok: boolean; error: string | null }> {
    if (!validAddress(channel, address))
      throw Errors.validation([{ path: "address", message: channel === "telegram" ? "Enter a chat id (e.g. -1001234567890) or @channel" : channel === "whatsapp" ? "Enter the number with country code, e.g. +919876543210" : "Enter an email address" }]);
    const setup = await col<ChannelDoc>("notification_channels").findOne({ channel });
    let error: string | null = null;
    let result: { provider: string; messageId: string | null } | null = null;
    try {
      result = await providers[channel].send(
        { address, title: "VMS test message", body: `Alerts from VMS will arrive here. Sent by ${actor.userName}.`, severity: "info", link: `${env().WEB_APP_URL}/alerts/` },
        { config: (setup?.config as Record<string, unknown>) ?? {}, secret: setup?.secret ? decryptSecret(setup.secret, env().DATA_ENCRYPTION_KEY) : null },
      );
    } catch (err) {
      error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    }
    await tx(async () => {
      const now = new Date();
      await col<DeliveryDoc>("notification_deliveries").insertOne({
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
      if (setup) await col<ChannelDoc>("notification_channels").updateOne({ _id: setup._id }, { $set: { lastTestAt: now, lastError: error } });
    });
    return { ok: !error, error };
  }

  // ── targets ──

  listTargets(): Promise<TargetItem[]> {
    return tx(async () => this.targetItems(await col<TargetDoc>("notification_targets").find({}, { sort: { channel: 1, name: 1 } }).toArray()));
  }

  async createTarget(
    actor: AuthContext,
    input: { channel: ExternalChannel; name: string; address: string; vendorId?: string | null; vehicleId?: string | null; minSeverity: string; enabled: boolean },
  ): Promise<TargetItem> {
    if (!validAddress(input.channel, input.address)) throw Errors.validation([{ path: "address", message: "Check the address for this channel" }]);
    const id = uuidv7();
    await tx(async () => {
      const vendorId = await this.scopeVendor(input.vendorId ?? null, input.vehicleId ?? null);
      if (actor.scope !== "tenant" && (!vendorId || !actor.vendorIds.includes(vendorId))) throw Errors.forbidden("You can add destinations only for your own vendors.");
      await col<TargetDoc>("notification_targets").insertOne({
        id,
        tenantId: actor.tenantId!,
        channel: input.channel,
        name: input.name,
        address: input.address,
        vendorId,
        vehicleId: input.vehicleId ?? null,
        minSeverity: input.minSeverity,
        enabled: input.enabled,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await auditService.record({ action: "notification.target_created", entityType: "notification_target", entityId: id, after: { channel: input.channel, name: input.name, vendorId, vehicleId: input.vehicleId ?? null } });
    });
    return (await this.listTargets()).find((t) => t.id === id)!;
  }

  async updateTarget(
    actor: AuthContext,
    id: string,
    input: Partial<{ channel: ExternalChannel; name: string; address: string; vendorId: string | null; vehicleId: string | null; minSeverity: string; enabled: boolean }> & { version: number },
  ): Promise<TargetItem> {
    await tx(async () => {
      const t = await col<TargetDoc>("notification_targets").findOne({ _id: id });
      // SELECT … FOR UPDATE under RLS did not return organization rows to vendor users.
      if (!t || hiddenFromWrites(actor, t)) throw Errors.notFound("Destination");
      assertVersion(t, input.version);
      const channel = input.channel ?? (t.channel as ExternalChannel);
      const address = input.address ?? t.address;
      if (!validAddress(channel, address)) throw Errors.validation([{ path: "address", message: "Check the address for this channel" }]);
      const scopeChanged = input.vendorId !== undefined || input.vehicleId !== undefined;
      const vehicleId = input.vehicleId !== undefined ? input.vehicleId : t.vehicleId;
      const vendorId = scopeChanged ? await this.scopeVendor(input.vendorId !== undefined ? input.vendorId : t.vendorId, vehicleId) : t.vendorId;
      await col<TargetDoc>("notification_targets").updateOne(
        { _id: id },
        {
          $set: { channel, address, name: input.name ?? t.name, vendorId, vehicleId, minSeverity: input.minSeverity ?? t.minSeverity, enabled: input.enabled ?? t.enabled, updatedBy: actor.userId },
          $inc: { version: 1 },
        },
      );
      await auditService.record({ action: "notification.target_updated", entityType: "notification_target", entityId: id });
    });
    return (await this.listTargets()).find((t) => t.id === id)!;
  }

  async removeTarget(actor: AuthContext, id: string): Promise<void> {
    await tx(async () => {
      const t = found(await col<TargetDoc>("notification_targets").findOne({ _id: id }), "Destination");
      // Under RLS the DELETE silently matched no organization row for a vendor user (the audit entry was still written).
      if (!hiddenFromWrites(actor, t)) await col<TargetDoc>("notification_targets").deleteOne({ _id: id });
      await auditService.record({ action: "notification.target_removed", entityType: "notification_target", entityId: id });
    });
  }

  private async scopeVendor(vendorId: string | null, vehicleId: string | null): Promise<string | null> {
    if (!vehicleId) return vendorId;
    const v = found(await col("vehicles").findOne({ _id: vehicleId }, { projection: { vendorId: 1 } }), "Vehicle");
    return v.vendorId as string;
  }

  private async targetItems(rows: TargetDoc[]): Promise<TargetItem[]> {
    const vendorIds = [...new Set(rows.map((r) => r.vendorId).filter((v): v is string => !!v))];
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId).filter((v): v is string => !!v))];
    const vendorRows: Document[] = vendorIds.length ? await col("vendors").find({ _id: { $in: vendorIds } }, { projection: { _id: 1, name: 1 } }).toArray() : [];
    const vehicleRows: Document[] = vehicleIds.length ? await col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray() : [];
    return rows.map((r) => {
      const vendor = vendorRows.find((v) => v._id === r.vendorId);
      const vehicle = vehicleRows.find((v) => v._id === r.vehicleId);
      return {
        id: r._id,
        channel: r.channel as ExternalChannel,
        name: r.name,
        address: r.address,
        vendor: vendor ? { id: String(vendor._id), name: String(vendor.name) } : null,
        vehicle: vehicle ? { id: String(vehicle._id), registrationNumber: String(vehicle.registrationNumber) } : null,
        minSeverity: r.minSeverity as TargetItem["minSeverity"],
        enabled: r.enabled,
        version: r.version,
      };
    });
  }

  // ── delivery log and settings ──

  deliveries(q: { status?: string; channel?: string; alertId?: string; cursor?: string; limit: number }): Promise<Page<DeliveryItem>> {
    return tx(async () => {
      const filters: Document[] = [];
      if (q.status === "problem") filters.push({ status: { $in: ["failed", "retrying", "skipped"] } });
      else if (q.status) filters.push({ status: q.status });
      if (q.channel) filters.push({ channel: q.channel });
      else filters.push({ channel: { $ne: "in_app" } });
      if (q.alertId) filters.push({ alertId: q.alertId });
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        const when = new Date(at ?? "");
        if (id && !Number.isNaN(when.getTime())) filters.push({ $or: [{ createdAt: { $lt: when } }, { createdAt: when, _id: { $lt: id } }] });
      }
      const rows = await col<DeliveryDoc>("notification_deliveries")
        .find({ $and: filters } as Filter<DeliveryDoc>, { sort: { createdAt: -1, _id: -1 }, limit: q.limit + 1 })
        .toArray();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await deliveryItems(page), nextCursor: rows.length > q.limit && last ? `${last.createdAt.toISOString()}|${last._id}` : null };
    });
  }

  async settings(actor: AuthContext): Promise<NotificationSettings> {
    const t = await sys("tenants").findOne({ _id: actor.tenantId! }, { projection: { settings: 1 } });
    const n = (t?.settings as { notifications?: Partial<NotificationSettings> } | null | undefined)?.notifications;
    return { quietHours: n?.quietHours ?? null };
  }

  async updateSettings(actor: AuthContext, input: NotificationSettings): Promise<NotificationSettings> {
    await tx(async () => {
      // jsonb_set(coalesce(settings,'{}'), '{notifications}', coalesce(settings->'notifications','{}') || {quietHours})
      await sys("tenants").updateOne({ _id: actor.tenantId! }, [
        {
          $set: {
            settings: {
              $mergeObjects: [
                { $ifNull: ["$settings", {}] },
                { notifications: { $mergeObjects: [{ $ifNull: ["$settings.notifications", {}] }, { quietHours: { $literal: input.quietHours } }] } },
              ],
            },
            updatedAt: "$$NOW",
          },
        },
      ]);
      await auditService.record({ action: "notification.settings_updated", entityType: "tenant", entityId: actor.tenantId!, after: input });
    });
    return this.settings(actor);
  }

  // ── inbox (in-app notifications of the signed-in user) ──

  inbox(actor: AuthContext, q: { unread?: boolean; limit: number }): Promise<{ items: InboxItem[]; unread: number }> {
    return tx(async () => {
      const deliveries = col<DeliveryDoc>("notification_deliveries");
      const mine = { userId: actor.userId, channel: "in_app" };
      const rows = await deliveries.find(q.unread ? { ...mine, readAt: null } : mine, { sort: { createdAt: -1 }, limit: q.limit }).toArray();
      const n = await deliveries.countDocuments({ ...mine, readAt: null });
      return {
        items: rows.map((r) => ({ id: r._id, alertId: r.alertId, link: r.link ?? null, title: r.title, body: r.body, severity: r.severity as InboxItem["severity"], read: !!r.readAt, createdAt: r.createdAt.toISOString() })),
        unread: n,
      };
    });
  }

  /** Puts a message in these users' bells, inside the caller's transaction; open tabs get it once it commits. */
  async sendInApp(tenantId: string, userIds: string[], m: { kind: string; title: string; body: string; link: string }): Promise<void> {
    if (!userIds.length) return;
    const now = new Date();
    const rows: DeliveryDoc[] = userIds.map((userId) => {
      const id = uuidv7();
      return { _id: id, id, tenantId, alertId: null, ...m, channel: "in_app", userId, targetId: null, address: null, severity: "info", status: "delivered", attempts: 0, nextAttemptAt: now, provider: "in_app", providerMessageId: null, error: null, sentAt: now, deliveredAt: now, readAt: null, createdAt: now, updatedAt: now };
    });
    await col<DeliveryDoc>("notification_deliveries").insertMany(rows);
    afterCommit(async () => {
      for (const r of rows) await liveBus.publish({ tenantId, vendorId: null, userId: r.userId, message: { type: "notification", id: r._id, alertId: null, link: m.link, body: m.body, title: m.title, severity: r.severity } });
    });
  }

  markRead(actor: AuthContext, input: { ids?: string[]; all?: boolean }): Promise<{ unread: number }> {
    return tx(async () => {
      const deliveries = col<DeliveryDoc>("notification_deliveries");
      const mine = { userId: actor.userId, channel: "in_app", readAt: null };
      if (input.all) await deliveries.updateMany(mine, { $set: { readAt: new Date() } });
      else if (input.ids?.length) await deliveries.updateMany({ ...mine, _id: { $in: input.ids } }, { $set: { readAt: new Date() } });
      return { unread: await deliveries.countDocuments(mine) };
    });
  }

  // ── WhatsApp status webhook ──

  /** Meta's subscription check: echo the challenge when the verify token matches. */
  verifyWhatsApp(mode: string | undefined, token: string | undefined, challenge: string | undefined): string {
    const verifyToken = env().WHATSAPP_VERIFY_TOKEN;
    if (mode !== "subscribe" || !verifyToken || !token || !safeEqual(token, verifyToken)) throw Errors.forbidden("Verification failed");
    return challenge ?? "";
  }

  /** Delivery / read / failure receipts (signed with the app secret). */
  async whatsAppStatus(signature: string | undefined, rawBody: Buffer | undefined, body: unknown): Promise<{ updated: number }> {
    const secret = env().WHATSAPP_APP_SECRET;
    if (!secret) throw Errors.forbidden("WhatsApp webhooks are not configured");
    const expected = `sha256=${createHmac("sha256", secret).update(rawBody ?? Buffer.alloc(0)).digest("hex")}`;
    if (!signature || !safeEqual(signature, expected)) throw Errors.unauthenticated("Invalid signature");
    const statuses = ((body as { entry?: { changes?: { value?: { statuses?: { id: string; status: string; errors?: { title?: string; message?: string }[] }[] } }[] }[] } | null)?.entry ?? [])
      .flatMap((e) => e.changes ?? [])
      .flatMap((c) => c.value?.statuses ?? []);
    let updated = 0;
    for (const s of statuses) {
      const err = s.errors?.map((e) => e.message ?? e.title).join("; ") ?? null;
      if (await providerStatus("whatsapp", s.id, s.status, err)) updated += 1;
    }
    return { updated };
  }
}

export const notificationsService = new NotificationsService();

/** Rank of a delivery status for provider receipts: sent → delivered → read (others 0). */
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

/**
 * Port of notification_provider_status(): delivery receipts from providers, matched by message id.
 * Statuses only move forward: sent → delivered → read, or → failed.
 */
async function providerStatus(provider: string, messageId: string, status: string, error: string | null): Promise<boolean> {
  if (!["delivered", "read", "failed"].includes(status)) return false;
  if (typeof messageId !== "string") return false;
  const target = status === "delivered" ? 2 : status === "read" ? 3 : 4;
  const from = DELIVERY_STATUSES.filter((s) => s !== "failed" && (RANK[s] ?? 0) < target);
  const reached = status === "delivered" || status === "read";
  const res = await sys<DeliveryDoc>("notification_deliveries").updateOne({ provider, providerMessageId: messageId, status: { $in: from } }, [
    {
      $set: {
        status: { $literal: status },
        deliveredAt: reached ? { $ifNull: ["$deliveredAt", "$$NOW"] } : "$deliveredAt",
        readAt: status === "read" ? { $ifNull: ["$readAt", "$$NOW"] } : "$readAt",
        error: status === "failed" ? { $literal: error === null ? null : error.slice(0, 500) } : "$error",
        updatedAt: "$$NOW",
      },
    },
  ]);
  return res.matchedCount > 0;
}
