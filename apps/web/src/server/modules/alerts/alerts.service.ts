import "server-only";
import type { AlertDetail, AlertItem, AlertSummary, DeliveryItem, Page } from "@vms/contracts";
import { SEVERITIES } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { afterCommit, col, sys, tx } from "../../core/mongo";
import { assertVersion, found } from "../../core/query";
import { addDays, tenantSettings } from "../../core/tenant-settings";
import { liveBus } from "../tracking/live-bus.service";
import type { AlertDoc, DeliveryDoc } from "./types";

// Port of apps/api/src/modules/alerts/alerts.service.ts.

type AlertRow = AlertDoc;
type DeliveryRow = DeliveryDoc;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Keyset cursor "<timestamp>|<id>" → the old `(ts, id) < (at, id)` row comparison. */
function before(field: string, cursor: string): Document | null {
  const [at, id] = cursor.split("|");
  const when = new Date(at ?? "");
  if (!id || Number.isNaN(when.getTime())) return null;
  return { $or: [{ [field]: { $lt: when } }, { [field]: when, _id: { $lt: id } }] };
}

export class AlertsService {
  list(q: { status?: string; severity?: string; type?: string; vendorId?: string; vehicleId?: string; tripId?: string; cursor?: string; limit: number }): Promise<Page<AlertItem>> {
    return tx(async () => {
      const filters: Document[] = [];
      if (q.status === "active") filters.push({ status: { $ne: "resolved" } });
      else if (q.status) filters.push({ status: q.status });
      if (q.severity) filters.push({ severity: q.severity });
      if (q.type) filters.push({ type: q.type });
      if (q.vendorId) filters.push({ vendorId: q.vendorId });
      if (q.vehicleId) filters.push({ vehicleId: q.vehicleId });
      if (q.tripId) filters.push({ tripId: q.tripId });
      if (q.cursor) {
        const c = before("lastDetectedAt", q.cursor);
        if (c) filters.push(c);
      }
      const rows = await col<AlertDoc>("alerts")
        .find((filters.length ? { $and: filters } : {}) as Filter<AlertDoc>, { sort: { lastDetectedAt: -1, _id: -1 }, limit: q.limit + 1 })
        .toArray();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.items(page), nextCursor: rows.length > q.limit && last ? `${last.lastDetectedAt.toISOString()}|${last._id}` : null };
    });
  }

  get(id: string): Promise<AlertDetail> {
    return tx(async () => {
      const row = found(await col<AlertDoc>("alerts").findOne({ _id: id }), "Alert");
      const [item] = await this.items([row]);
      const deliveries = await col<DeliveryDoc>("notification_deliveries").find({ alertId: id }, { sort: { createdAt: -1 } }).toArray();
      return { ...item!, deliveries: await deliveryItems(deliveries) };
    });
  }

  summary(): Promise<AlertSummary> {
    return tx(async () => {
      const { timezone, today } = await tenantSettings();
      const firstDay = addDays(today, -13);
      const since = new Date(Date.now() - 15 * 86_400_000);
      const alerts = col<AlertDoc>("alerts");
      const active = (
        await alerts.aggregate<{ _id: { severity: string; type: string; status: string }; n: number }>([
          { $match: { status: { $ne: "resolved" } } },
          { $group: { _id: { severity: "$severity", type: "$type", status: "$status" }, n: { $sum: 1 } } },
        ])
      ).map((r) => ({ ...r._id, n: r.n }));
      const daily = (
        await alerts.aggregate<{ _id: { day: string; severity: string }; n: number }>([
          { $match: { firstDetectedAt: { $gte: since } } },
          { $group: { _id: { day: { $dateToString: { date: "$firstDetectedAt", format: "%Y-%m-%d", timezone } }, severity: "$severity" }, n: { $sum: 1 } } },
        ])
      ).map((r) => ({ ...r._id, n: r.n }));
      // alerts INNER JOIN vehicles (visible vehicles only), top 5 by count.
      const perVehicle = await alerts.aggregate<{ _id: string; n: number }>([
        { $match: { firstDetectedAt: { $gte: since }, vehicleId: { $type: "string" } } },
        { $group: { _id: "$vehicleId", n: { $sum: 1 } } },
        { $sort: { n: -1 } },
      ]);
      const vehicleRows = perVehicle.length
        ? await col("vehicles").find({ _id: { $in: perVehicle.map((p) => p._id) } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray()
        : [];
      const top = perVehicle
        .map((p) => ({ v: vehicleRows.find((v) => v._id === p._id), n: p.n }))
        .filter((t) => !!t.v)
        .slice(0, 5)
        .map((t) => ({ id: String(t.v!._id), registrationNumber: String(t.v!.registrationNumber), n: t.n }));
      const delivery = (
        await col<DeliveryDoc>("notification_deliveries").aggregate<{ _id: string; n: number }>([
          { $match: { channel: { $ne: "in_app" }, createdAt: { $gte: new Date(Date.now() - 7 * 86_400_000) } } },
          { $group: { _id: "$status", n: { $sum: 1 } } },
        ])
      ).map((r) => ({ status: r._id, n: r.n }));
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
    await tx(async () => {
      const a = found(await col<AlertDoc>("alerts").findOne({ _id: id }), "Alert");
      if (input.version !== undefined) assertVersion(a, input.version);
      await this.apply(actor, a, action, input.note ?? null);
    });
    return this.get(id);
  }

  async bulk(actor: AuthContext, ids: string[], action: "acknowledge" | "resolve", note: string | null): Promise<{ updated: number }> {
    let updated = 0;
    await tx(async () => {
      updated = 0; // the transaction callback may be retried
      const rows = await col<AlertDoc>("alerts").find({ _id: { $in: ids }, status: { $ne: "resolved" } }).toArray();
      for (const a of rows) {
        if (action === "acknowledge" && a.status !== "open") continue;
        await this.apply(actor, a, action, note);
        updated += 1;
      }
    });
    return { updated };
  }

  private async apply(actor: AuthContext, a: AlertRow, action: "acknowledge" | "resolve", note: string | null): Promise<void> {
    if (a.status === "resolved") throw Errors.conflict("The alert is already resolved.");
    if (action === "acknowledge" && a.status !== "open") throw Errors.conflict("The alert is already acknowledged.");
    const now = new Date();
    await col<AlertDoc>("alerts").updateOne(
      { _id: a._id },
      {
        $set:
          action === "acknowledge"
            ? { status: "acknowledged", acknowledgedAt: now, acknowledgedBy: actor.userId, resolution: note ?? a.resolution }
            : { status: "resolved", resolvedAt: now, resolvedBy: actor.userId, acknowledgedAt: a.acknowledgedAt ?? now, acknowledgedBy: a.acknowledgedBy ?? actor.userId, resolution: note ?? "Resolved" },
        $inc: { version: 1 },
      },
    );
    // In-app notifications of this alert are read once someone acts on it.
    await col<DeliveryDoc>("notification_deliveries").updateMany({ alertId: a._id, userId: actor.userId, readAt: null }, { $set: { readAt: now } });
    await auditService.record({
      action: action === "acknowledge" ? "alert.acknowledged" : "alert.resolved",
      entityType: "alert",
      entityId: a._id,
      before: { status: a.status },
      after: { status: action === "acknowledge" ? "acknowledged" : "resolved", note },
    });
    await eventsService.emit({
      type: action === "acknowledge" ? "alert.acknowledged" : "alert.resolved",
      aggregateType: "alert",
      aggregateId: a._id,
      vendorId: a.vendorId,
      payload: { alertId: a._id, by: actor.userId, note },
    });
    const message = { type: "alert" as const, alertId: a._id, severity: a.severity, status: action === "acknowledge" ? "acknowledged" : "resolved" };
    afterCommit(() => liveBus.publish({ tenantId: a.tenantId, vendorId: a.vendorId, message }));
  }

  private async items(rows: AlertRow[]): Promise<AlertItem[]> {
    if (!rows.length) return [];
    const ids = (k: "vendorId" | "vehicleId" | "driverId" | "tripId") => [...new Set(rows.map((r) => r[k]).filter((v): v is string => !!v))];
    const pick = async (name: string, list: string[], fields: Record<string, 1>, scoped = true) =>
      list.length ? (scoped ? col(name) : sys(name)).find({ _id: { $in: list } }, { projection: { _id: 1, ...fields } }).toArray() : [];
    const vendorRows = await pick("vendors", ids("vendorId"), { name: 1 });
    const vehicleRows = await pick("vehicles", ids("vehicleId"), { registrationNumber: 1 });
    const driverRows = await pick("drivers", ids("driverId"), { name: 1 });
    const tripRows = await pick("trips", ids("tripId"), { code: 1 });
    const ruleRows = await pick("alert_rules", [...new Set(rows.filter((r) => r.type === "custom" && r.ruleId).map((r) => r.ruleId!))], { name: 1 });
    const people = [...new Set(rows.flatMap((r) => [r.acknowledgedBy, r.resolvedBy]).filter((v): v is string => !!v))];
    const userRows = await pick("users", people, { name: 1 }, false);
    const userName = (id: string | null) => (id ? ((userRows.find((u) => u._id === id)?.name as string | undefined) ?? "System") : null);
    const ref = <K extends string>(r: Document | undefined, key: K) => (r ? ({ id: String(r._id), [key]: r[key] } as { id: string } & Record<K, string>) : null);
    return rows.map((r) => {
      const rule = ruleRows.find((x) => x._id === r.ruleId);
      return {
        id: r._id,
        type: r.type as AlertItem["type"],
        severity: r.severity as AlertItem["severity"],
        title: r.title,
        message: r.message,
        status: r.status as AlertItem["status"],
        occurrences: r.occurrences,
        vendor: ref(vendorRows.find((v) => v._id === r.vendorId), "name"),
        vehicle: ref(vehicleRows.find((v) => v._id === r.vehicleId), "registrationNumber"),
        driver: ref(driverRows.find((d) => d._id === r.driverId), "name"),
        trip: ref(tripRows.find((t) => t._id === r.tripId), "code"),
        rule: rule ? { id: String(rule._id), name: (rule.name as string | null) ?? "Custom rule" } : null,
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

export const alertsService = new AlertsService();

/** Delivery rows with a readable recipient (user name, target name, masked address). */
export async function deliveryItems(rows: DeliveryRow[]): Promise<DeliveryItem[]> {
  const userIds = [...new Set(rows.map((r) => r.userId).filter((v): v is string => !!v))];
  const targetIds = [...new Set(rows.map((r) => r.targetId).filter((v): v is string => !!v))];
  const userRows = userIds.length ? await sys("users").find({ _id: { $in: userIds } }, { projection: { _id: 1, name: 1 } }).toArray() : [];
  const targetRows = targetIds.length ? await col("notification_targets").find({ _id: { $in: targetIds } }, { projection: { _id: 1, name: 1 } }).toArray() : [];
  return rows.map((r) => ({
    id: r._id,
    alertId: r.alertId,
    kind: r.kind as DeliveryItem["kind"],
    channel: r.channel as DeliveryItem["channel"],
    recipient: (targetRows.find((t) => t._id === r.targetId)?.name as string | undefined) ?? (userRows.find((u) => u._id === r.userId)?.name as string | undefined) ?? r.address ?? "—",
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
