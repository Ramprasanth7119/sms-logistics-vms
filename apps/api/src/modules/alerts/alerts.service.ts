import { Injectable } from "@nestjs/common";
import type { AlertDetail, AlertItem, AlertSummary, DeliveryItem, Page } from "@vms/contracts";
import { alertRules, alerts, drivers, notificationDeliveries, notificationTargets, trips, users, vehicles, vendors } from "@vms/db";
import { SEVERITIES } from "@vms/domain";
import { and, desc, eq, gte, inArray, ne, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { assertVersion, found } from "../../common/query";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";
import { LiveBus } from "../tracking/live-bus.service";

type AlertRow = typeof alerts.$inferSelect;
type DeliveryRow = typeof notificationDeliveries.$inferSelect;
type Tx = Parameters<Parameters<DatabaseService["tx"]>[0]>[0];

const iso = (d: Date | null) => (d ? d.toISOString() : null);

@Injectable()
export class AlertsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly live: LiveBus,
  ) {}

  list(q: { status?: string; severity?: string; type?: string; vendorId?: string; vehicleId?: string; tripId?: string; cursor?: string; limit: number }): Promise<Page<AlertItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (q.status === "active") filters.push(ne(alerts.status, "resolved"));
      else if (q.status) filters.push(eq(alerts.status, q.status));
      if (q.severity) filters.push(eq(alerts.severity, q.severity));
      if (q.type) filters.push(eq(alerts.type, q.type));
      if (q.vendorId) filters.push(eq(alerts.vendorId, q.vendorId));
      if (q.vehicleId) filters.push(eq(alerts.vehicleId, q.vehicleId));
      if (q.tripId) filters.push(eq(alerts.tripId, q.tripId));
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        filters.push(sql`(${alerts.lastDetectedAt}, ${alerts.id}) < (${at}::timestamptz, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(alerts)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(alerts.lastDetectedAt), desc(alerts.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.items(tx, page), nextCursor: rows.length > q.limit && last ? `${last.lastDetectedAt.toISOString()}|${last.id}` : null };
    });
  }

  get(id: string): Promise<AlertDetail> {
    return this.db.tx(async (tx) => {
      const row = found((await tx.select().from(alerts).where(eq(alerts.id, id)))[0], "Alert");
      const [item] = await this.items(tx, [row]);
      const deliveries = await tx.select().from(notificationDeliveries).where(eq(notificationDeliveries.alertId, id)).orderBy(desc(notificationDeliveries.createdAt));
      return { ...item!, deliveries: await deliveryItems(tx, deliveries) };
    });
  }

  summary(): Promise<AlertSummary> {
    return this.db.tx(async (tx) => {
      const { timezone, today } = await tenantSettings(tx);
      const firstDay = addDays(today, -13);
      const since = new Date(Date.now() - 15 * 86_400_000);
      const active = await tx
        .select({ severity: alerts.severity, type: alerts.type, status: alerts.status, n: sql<number>`count(*)::int` })
        .from(alerts)
        .where(ne(alerts.status, "resolved"))
        .groupBy(alerts.severity, alerts.type, alerts.status);
      const daily = await tx
        .select({ day: sql<string>`to_char(${alerts.firstDetectedAt} at time zone ${timezone}, 'YYYY-MM-DD')`, severity: alerts.severity, n: sql<number>`count(*)::int` })
        .from(alerts)
        .where(gte(alerts.firstDetectedAt, since))
        .groupBy(sql`1`, alerts.severity);
      const top = await tx
        .select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber, n: sql<number>`count(*)::int` })
        .from(alerts)
        .innerJoin(vehicles, eq(vehicles.id, alerts.vehicleId))
        .where(gte(alerts.firstDetectedAt, since))
        .groupBy(vehicles.id, vehicles.registrationNumber)
        .orderBy(desc(sql`count(*)`))
        .limit(5);
      const delivery = await tx
        .select({ status: notificationDeliveries.status, n: sql<number>`count(*)::int` })
        .from(notificationDeliveries)
        .where(and(ne(notificationDeliveries.channel, "in_app"), gte(notificationDeliveries.createdAt, new Date(Date.now() - 7 * 86_400_000))))
        .groupBy(notificationDeliveries.status);
      const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, active.filter((a) => a.severity === s).reduce((n, a) => n + a.n, 0)])) as AlertSummary["bySeverity"];
      const byType = new Map<string, number>();
      for (const a of active) byType.set(a.type, (byType.get(a.type) ?? 0) + a.n);
      const days: AlertSummary["daily"] = [];
      for (let i = 0; i < 14; i++) {
        const date = addDays(firstDay, i);
        const of = (s: string) => daily.find((d) => d.day === date && d.severity === s)?.n ?? 0;
        days.push({ date, info: of("info"), warning: of("warning"), serious: of("serious"), critical: of("critical") });
      }
      const count = (...s: string[]) => delivery.filter((d) => s.includes(d.status)).reduce((n, d) => n + d.n, 0);
      return {
        active: active.reduce((n, a) => n + a.n, 0),
        unacknowledged: active.filter((a) => a.status === "open").reduce((n, a) => n + a.n, 0),
        bySeverity,
        byType: [...byType.entries()].map(([type, n]) => ({ type: type as AlertItem["type"], count: n })).sort((a, b) => b.count - a.count),
        daily: days,
        topVehicles: top.map((t) => ({ vehicle: { id: t.id, registrationNumber: t.registrationNumber }, count: t.n })),
        deliveries: { sent: count("sent", "delivered", "read"), failed: count("failed"), pending: count("queued", "sending", "retrying") },
      };
    });
  }

  async act(actor: AuthContext, id: string, action: "acknowledge" | "resolve", input: { note?: string | null; version?: number }): Promise<AlertDetail> {
    await this.db.tx(async (tx) => {
      const a = found((await tx.select().from(alerts).where(eq(alerts.id, id)).for("update"))[0], "Alert");
      if (input.version !== undefined) assertVersion(a, input.version);
      await this.apply(tx, actor, a, action, input.note ?? null);
    });
    return this.get(id);
  }

  async bulk(actor: AuthContext, ids: string[], action: "acknowledge" | "resolve", note: string | null): Promise<{ updated: number }> {
    let updated = 0;
    await this.db.tx(async (tx) => {
      const rows = await tx.select().from(alerts).where(and(inArray(alerts.id, ids), ne(alerts.status, "resolved"))).for("update");
      for (const a of rows) {
        if (action === "acknowledge" && a.status !== "open") continue;
        await this.apply(tx, actor, a, action, note);
        updated += 1;
      }
    });
    return { updated };
  }

  private async apply(tx: Tx, actor: AuthContext, a: AlertRow, action: "acknowledge" | "resolve", note: string | null): Promise<void> {
    if (a.status === "resolved") throw Errors.conflict("The alert is already resolved.");
    if (action === "acknowledge" && a.status !== "open") throw Errors.conflict("The alert is already acknowledged.");
    const now = new Date();
    await tx
      .update(alerts)
      .set(
        action === "acknowledge"
          ? { status: "acknowledged", acknowledgedAt: now, acknowledgedBy: actor.userId, resolution: note ?? a.resolution, version: sql`${alerts.version} + 1` }
          : { status: "resolved", resolvedAt: now, resolvedBy: actor.userId, acknowledgedAt: a.acknowledgedAt ?? now, acknowledgedBy: a.acknowledgedBy ?? actor.userId, resolution: note ?? "Resolved", version: sql`${alerts.version} + 1` },
      )
      .where(eq(alerts.id, a.id));
    // In-app notifications of this alert are read once someone acts on it.
    await tx.update(notificationDeliveries).set({ readAt: now }).where(and(eq(notificationDeliveries.alertId, a.id), eq(notificationDeliveries.userId, actor.userId), sql`${notificationDeliveries.readAt} is null`));
    await this.audit.record(tx, { action: action === "acknowledge" ? "alert.acknowledged" : "alert.resolved", entityType: "alert", entityId: a.id, before: { status: a.status }, after: { status: action === "acknowledge" ? "acknowledged" : "resolved", note } });
    await this.events.emit(tx, { type: action === "acknowledge" ? "alert.acknowledged" : "alert.resolved", aggregateType: "alert", aggregateId: a.id, vendorId: a.vendorId, payload: { alertId: a.id, by: actor.userId, note } });
    await this.live.publish({ tenantId: a.tenantId, vendorId: a.vendorId, message: { type: "alert", alertId: a.id, severity: a.severity, status: action === "acknowledge" ? "acknowledged" : "resolved" } });
  }

  private async items(tx: Tx, rows: AlertRow[]): Promise<AlertItem[]> {
    if (!rows.length) return [];
    const ids = <K extends keyof AlertRow>(k: K) => [...new Set(rows.map((r) => r[k]).filter((v): v is NonNullable<AlertRow[K]> => !!v))] as string[];
    const pick = async <T>(list: string[], q: (l: string[]) => Promise<T[]>) => (list.length ? q(list) : []);
    const vendorRows = await pick(ids("vendorId"), (l) => tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, l)));
    const vehicleRows = await pick(ids("vehicleId"), (l) => tx.select({ id: vehicles.id, registrationNumber: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, l)));
    const driverRows = await pick(ids("driverId"), (l) => tx.select({ id: drivers.id, name: drivers.name }).from(drivers).where(inArray(drivers.id, l)));
    const tripRows = await pick(ids("tripId"), (l) => tx.select({ id: trips.id, code: trips.code }).from(trips).where(inArray(trips.id, l)));
    const ruleRows = await pick([...new Set(rows.filter((r) => r.type === "custom" && r.ruleId).map((r) => r.ruleId!))], (l) => tx.select({ id: alertRules.id, name: alertRules.name }).from(alertRules).where(inArray(alertRules.id, l)));
    const people = [...new Set(rows.flatMap((r) => [r.acknowledgedBy, r.resolvedBy]).filter((v): v is string => !!v))];
    const userRows = await pick(people, (l) => tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, l)));
    const userName = (id: string | null) => (id ? (userRows.find((u) => u.id === id)?.name ?? "System") : null);
    return rows.map((r) => {
      const rule = ruleRows.find((x) => x.id === r.ruleId);
      return {
        id: r.id,
        type: r.type as AlertItem["type"],
        severity: r.severity as AlertItem["severity"],
        title: r.title,
        message: r.message,
        status: r.status as AlertItem["status"],
        occurrences: r.occurrences,
        vendor: vendorRows.find((v) => v.id === r.vendorId) ?? null,
        vehicle: vehicleRows.find((v) => v.id === r.vehicleId) ?? null,
        driver: driverRows.find((d) => d.id === r.driverId) ?? null,
        trip: tripRows.find((t) => t.id === r.tripId) ?? null,
        rule: rule ? { id: rule.id, name: rule.name ?? "Custom rule" } : null,
        firstDetectedAt: r.firstDetectedAt.toISOString(),
        lastDetectedAt: r.lastDetectedAt.toISOString(),
        acknowledgedAt: iso(r.acknowledgedAt),
        acknowledgedBy: r.acknowledgedAt ? userName(r.acknowledgedBy) : null,
        resolvedAt: iso(r.resolvedAt),
        resolvedBy: r.resolvedAt ? (userName(r.resolvedBy) ?? "Automatic") : null,
        resolution: r.resolution,
        escalatedAt: iso(r.escalatedAt),
        latitude: r.latitude,
        longitude: r.longitude,
        data: (r.data as Record<string, unknown>) ?? {},
        version: r.version,
      };
    });
  }
}

/** Delivery rows with a readable recipient (user name, target name, masked address). */
export async function deliveryItems(tx: Tx, rows: DeliveryRow[]): Promise<DeliveryItem[]> {
  const userIds = [...new Set(rows.map((r) => r.userId).filter((v): v is string => !!v))];
  const targetIds = [...new Set(rows.map((r) => r.targetId).filter((v): v is string => !!v))];
  const userRows = userIds.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [];
  const targetRows = targetIds.length ? await tx.select({ id: notificationTargets.id, name: notificationTargets.name }).from(notificationTargets).where(inArray(notificationTargets.id, targetIds)) : [];
  return rows.map((r) => ({
    id: r.id,
    alertId: r.alertId,
    kind: r.kind as DeliveryItem["kind"],
    channel: r.channel as DeliveryItem["channel"],
    recipient: targetRows.find((t) => t.id === r.targetId)?.name ?? userRows.find((u) => u.id === r.userId)?.name ?? r.address ?? "—",
    title: r.title,
    severity: r.severity as DeliveryItem["severity"],
    status: r.status as DeliveryItem["status"],
    attempts: r.attempts,
    error: r.error,
    nextAttemptAt: r.status === "retrying" || r.status === "queued" ? r.nextAttemptAt.toISOString() : null,
    sentAt: iso(r.sentAt),
    deliveredAt: iso(r.deliveredAt),
    createdAt: r.createdAt.toISOString(),
  }));
}
