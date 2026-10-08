import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { DOCUMENT_TYPE_LABELS, FUEL_EVENT_LABELS } from "@vms/contracts";
import { alertRules, alerts, customers, documents, drivers, fuelEvents, invoices, tenants, type Transaction, trips, vehicleStates, vehicles, vendors } from "@vms/db";
import { BUILT_IN_RULES, numParam, type Severity, todayIn, tripDelayMinutes, type TripStatus } from "@vms/domain";
import { and, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { runAsSystem } from "../common/context/system-context";
import { addDays } from "../common/tenant-settings";
import { DatabaseService } from "../infra/database/database.service";
import { AlertEngine, displayRegistration as reg, resolveRuleSet } from "../modules/alerts/alert-engine";
import { WorkerDatabase } from "./worker-database";

const SCAN_INTERVAL_MS = 60_000;
/** Documents and invoices change slowly: scan them at most every 30 minutes. */
const SLOW_SCAN_MS = 30 * 60_000;

const minutesText = (m: number) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`);

/**
 * Alerts that come from time passing rather than from a position: GPS offline / delayed, trip
 * delays, fuel anomalies, document expiry, overdue invoices; and escalation of alerts nobody has
 * acknowledged. Runs every minute per organization; every check raises or auto-resolves.
 */
@Injectable()
export class AlertScanner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AlertScanner.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly lastSlowScan = new Map<string, number>();

  constructor(
    private readonly workerDb: WorkerDatabase,
    private readonly db: DatabaseService,
    private readonly engine: AlertEngine,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.HOUSEKEEPING_DISABLED === "true") return;
    this.timer = setInterval(() => void this.runOnce().catch((err) => this.logger.error({ err }, "Alert scan failed")), SCAN_INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(options: { tenantId?: string; slow?: boolean } = {}): Promise<void> {
    const ids = options.tenantId ? [options.tenantId] : (await this.workerDb.db.execute<{ tenant_id: string }>(sql`select tenant_id from alert_tenants()`)).rows.map((r) => r.tenant_id);
    for (const tenantId of ids) {
      const slow = options.slow ?? Date.now() - (this.lastSlowScan.get(tenantId) ?? 0) >= SLOW_SCAN_MS;
      await runAsSystem(tenantId, "Alerts", async () => {
        const steps: [string, (tx: Transaction) => Promise<void>][] = [
          ["rules", (tx) => this.engine.ensureRules(tx, tenantId)],
          ["gps", (tx) => this.gps(tx, tenantId)],
          ["trips", (tx) => this.trips(tx, tenantId)],
          ["fuel", (tx) => this.fuel(tx, tenantId)],
          ...(slow
            ? ([
                ["documents", (tx) => this.documents(tx, tenantId)],
                ["finance", (tx) => this.finance(tx, tenantId)],
              ] as [string, (tx: Transaction) => Promise<void>][])
            : []),
          ["escalation", (tx) => this.escalate(tx)],
        ];
        for (const [name, step] of steps) {
          try {
            await this.db.tx(step);
          } catch (err) {
            this.logger.error({ err, tenantId, step: name }, "Alert scan step failed");
          }
        }
      });
      if (slow) this.lastSlowScan.set(tenantId, Date.now());
    }
  }

  /** No position for longer than the (per-vehicle) limit: offline; shorter delays: GPS delayed. */
  private async gps(tx: Transaction, tenantId: string): Promise<void> {
    const rows = await tx
      .select({ vehicleId: vehicleStates.vehicleId, vendorId: vehicleStates.vendorId, receivedAt: vehicleStates.receivedAt, lastAt: vehicleStates.lastAt, latitude: vehicleStates.latitude, longitude: vehicleStates.longitude, registration: vehicles.registrationNumber })
      .from(vehicleStates)
      .innerJoin(vehicles, eq(vehicles.id, vehicleStates.vehicleId))
      .where(and(eq(vehicles.lifecycleStatus, "active"), isNull(vehicles.deletedAt)));
    const allRules = await tx.select().from(alertRules);
    const now = Date.now();
    for (const v of rows) {
      const set = resolveRuleSet(allRules, v.vendorId, v.vehicleId).builtIn;
      const silentMin = Math.floor((now - v.receivedAt.getTime()) / 60_000);
      const offlineAfter = numParam(set.gps_offline.params, "minutes", 60);
      const staleAfter = numParam(set.gps_stale.params, "minutes", 15);
      const base = { vendorId: v.vendorId, vehicleId: v.vehicleId, at: new Date(), latitude: v.latitude, longitude: v.longitude, key: v.vehicleId };
      if (silentMin >= offlineAfter) {
        await this.engine.autoResolve(tx, tenantId, "gps_stale", v.vehicleId, "Now offline");
        await this.engine.raise(tx, tenantId, { ...base, type: "gps_offline", rule: set.gps_offline, title: `GPS offline: ${reg(v.registration)}`, message: `No position for ${minutesText(silentMin)} (last ${v.lastAt.toISOString()}).`, data: { lastAt: v.lastAt.toISOString(), silentMinutes: silentMin } });
      } else if (silentMin >= staleAfter) {
        await this.engine.raise(tx, tenantId, { ...base, type: "gps_stale", rule: set.gps_stale, title: `GPS delayed: ${reg(v.registration)}`, message: `Positions are ${minutesText(silentMin)} late.`, data: { silentMinutes: silentMin } });
      } else {
        await this.engine.autoResolve(tx, tenantId, "gps_offline", v.vehicleId, "Back online");
        await this.engine.autoResolve(tx, tenantId, "gps_stale", v.vehicleId, "Positions arriving again");
      }
    }
  }

  private async trips(tx: Transaction, tenantId: string): Promise<void> {
    const active = await tx
      .select({ id: trips.id, code: trips.code, status: trips.status, vendorId: trips.vendorId, vehicleId: trips.vehicleId, driverId: trips.driverId, plannedDepartureAt: trips.plannedDepartureAt, expectedArrivalAt: trips.expectedArrivalAt, startedAt: trips.startedAt, arrivedAt: trips.arrivedAt })
      .from(trips)
      .where(and(isNull(trips.deletedAt), inArray(trips.status, ["assigned", "dispatched", "running"])));
    const allRules = await tx.select().from(alertRules);
    const late = new Set<string>();
    for (const t of active) {
      const rule = resolveRuleSet(allRules, t.vendorId, t.vehicleId).builtIn.trip_delay;
      const minutes = tripDelayMinutes({ ...t, status: t.status as TripStatus });
      if (minutes < numParam(rule.params, "minutes", 60)) continue;
      late.add(t.id);
      const waiting = t.status !== "running";
      await this.engine.raise(tx, tenantId, {
        type: "trip_delay",
        key: t.id,
        rule,
        vendorId: t.vendorId,
        vehicleId: t.vehicleId,
        driverId: t.driverId,
        tripId: t.id,
        at: new Date(),
        title: `Trip ${t.code} ${minutesText(minutes)} late`,
        message: waiting ? `Not departed: planned departure was ${minutesText(minutes)} ago.` : `Running ${minutesText(minutes)} past the expected arrival.`,
        data: { delayMinutes: minutes, status: t.status },
      });
    }
    // Delay alerts of trips that finished or caught up.
    const open = await tx
      .select({ tripId: alerts.tripId })
      .from(alerts)
      .where(and(eq(alerts.type, "trip_delay"), ne(alerts.status, "resolved")));
    for (const a of open) if (a.tripId && !late.has(a.tripId)) await this.engine.autoResolve(tx, tenantId, "trip_delay", a.tripId, "Trip finished or back on time");
  }

  /** Each open fuel anomaly record raises one alert; resolving the record resolves it. */
  private async fuel(tx: Transaction, tenantId: string): Promise<void> {
    const since = new Date(Date.now() - 3 * 86_400_000);
    const rows = await tx
      .select({ id: fuelEvents.id, type: fuelEvents.type, status: fuelEvents.status, vendorId: fuelEvents.vendorId, vehicleId: fuelEvents.vehicleId, tripId: fuelEvents.tripId, detectedAt: fuelEvents.detectedAt, delta: fuelEvents.deltaLitres, stationary: fuelEvents.stationary, latitude: fuelEvents.latitude, longitude: fuelEvents.longitude, registration: vehicles.registrationNumber })
      .from(fuelEvents)
      .innerJoin(vehicles, eq(vehicles.id, fuelEvents.vehicleId))
      .where(and(ne(fuelEvents.type, "refill"), gt(fuelEvents.detectedAt, since)));
    for (const e of rows) {
      if (e.status !== "open") {
        await this.engine.autoResolve(tx, tenantId, "fuel_anomaly", e.id, `Reviewed: ${e.status}`);
        continue;
      }
      const litres = e.delta ? `${Math.abs(Number(e.delta)).toFixed(0)} L` : "";
      await this.engine.raise(tx, tenantId, {
        type: "fuel_anomaly",
        key: e.id,
        once: true,
        vendorId: e.vendorId,
        vehicleId: e.vehicleId,
        tripId: e.tripId,
        at: e.detectedAt,
        severity: e.type === "drop" && e.stationary ? "critical" : undefined,
        title: `${FUEL_EVENT_LABELS[e.type as keyof typeof FUEL_EVENT_LABELS] ?? "Fuel anomaly"}: ${reg(e.registration)}${litres ? ` (${litres})` : ""}`,
        message: e.type === "drop" ? `Tank level fell ${litres}${e.stationary ? " while the vehicle stood still (possible theft)" : ""}.` : (FUEL_EVENT_LABELS[e.type as keyof typeof FUEL_EVENT_LABELS] ?? e.type),
        latitude: e.latitude,
        longitude: e.longitude,
        data: { fuelEventId: e.id, kind: e.type },
      });
    }
  }

  /** Current documents expiring within the rule's days (warning) or expired (serious). */
  private async documents(tx: Transaction, tenantId: string): Promise<void> {
    const [tenant] = await tx.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    const today = todayIn(tenant?.timezone ?? "Asia/Kolkata");
    const allRules = await tx.select().from(alertRules);
    const days = Math.max(...[numParam(resolveRuleSet(allRules, null, null).builtIn.document_expiry.params, "days", 30), ...allRules.filter((r) => r.type === "document_expiry" && r.params).map((r) => numParam(r.params as Record<string, unknown>, "days", 0))]);
    const due = await tx
      .select({ id: documents.id, vendorId: documents.vendorId, ownerType: documents.ownerType, ownerId: documents.ownerId, docType: documents.docType, number: documents.number, expiresOn: documents.expiresOn })
      .from(documents)
      .where(and(eq(documents.isCurrent, 1), isNull(documents.deletedAt), lte(documents.expiresOn, addDays(today, days))));
    const vehicleIds = due.filter((d) => d.ownerType === "vehicle").map((d) => d.ownerId);
    const driverIds = due.filter((d) => d.ownerType === "driver").map((d) => d.ownerId);
    const vendorIds = due.filter((d) => d.ownerType === "vendor").map((d) => d.ownerId);
    const [vRows, dRows, venRows] = [
      vehicleIds.length ? await tx.select({ id: vehicles.id, name: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, vehicleIds)) : [],
      driverIds.length ? await tx.select({ id: drivers.id, name: drivers.name }).from(drivers).where(inArray(drivers.id, driverIds)) : [],
      vendorIds.length ? await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, vendorIds)) : [],
    ];
    const ownerName = (t: string, id: string) => (t === "vehicle" ? reg(vRows.find((x) => x.id === id)?.name ?? "") : t === "driver" ? dRows.find((x) => x.id === id)?.name : venRows.find((x) => x.id === id)?.name) ?? t;
    const flagged = new Set<string>();
    for (const d of due) {
      const vehicleId = d.ownerType === "vehicle" ? d.ownerId : null;
      const rule = resolveRuleSet(allRules, d.vendorId, vehicleId).builtIn.document_expiry;
      const left = Math.round((Date.parse(d.expiresOn!) - Date.parse(today)) / 86_400_000);
      if (left > numParam(rule.params, "days", 30)) continue;
      const expired = left < 0;
      const stage = expired ? "expired" : "due";
      flagged.add(`${d.id}:${stage}`);
      if (expired) await this.engine.autoResolve(tx, tenantId, "document_expiry", `${d.id}:due`, "Expired");
      const label = DOCUMENT_TYPE_LABELS[d.docType] ?? d.docType;
      await this.engine.raise(tx, tenantId, {
        type: "document_expiry",
        key: `${d.id}:${stage}`,
        once: true,
        rule,
        vendorId: d.vendorId,
        vehicleId,
        driverId: d.ownerType === "driver" ? d.ownerId : null,
        at: new Date(),
        severity: expired ? "serious" : undefined,
        title: `${label} ${expired ? "expired" : left === 0 ? "expires today" : `expires in ${left} days`}: ${ownerName(d.ownerType, d.ownerId)}`,
        message: `${label}${d.number ? ` ${d.number}` : ""} ${expired ? "expired on" : "expires on"} ${d.expiresOn}. Upload the renewed document to clear this alert.`,
        data: { documentId: d.id, docType: d.docType, expiresOn: d.expiresOn, ownerType: d.ownerType, ownerId: d.ownerId },
      });
    }
    // Renewed (no longer current) or no longer due: resolve.
    const open = await tx.select({ fingerprint: alerts.fingerprint }).from(alerts).where(and(eq(alerts.type, "document_expiry"), ne(alerts.status, "resolved")));
    for (const a of open) {
      const key = a.fingerprint.slice("document_expiry:".length);
      if (!flagged.has(key)) await this.engine.autoResolve(tx, tenantId, "document_expiry", key, "Document renewed");
    }
  }

  /** Customer invoices overdue by more than the rule's days (one alert per invoice). */
  private async finance(tx: Transaction, tenantId: string): Promise<void> {
    const [tenant] = await tx.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    const today = todayIn(tenant?.timezone ?? "Asia/Kolkata");
    const rule = await this.engine.rule(tx, tenantId, "finance_event", null, null);
    const overdueDays = numParam(rule.params, "overdueDays", BUILT_IN_RULES.finance_event.params.overdueDays as number);
    const rows = await tx
      .select({ id: invoices.id, number: invoices.number, dueDate: invoices.dueDate, total: invoices.total, paid: invoices.paid, status: invoices.status, customer: customers.name })
      .from(invoices)
      .innerJoin(customers, eq(customers.id, invoices.customerId))
      .where(inArray(invoices.status, ["issued", "partially_paid", "paid", "cancelled"]));
    for (const i of rows) {
      if (i.status === "paid" || i.status === "cancelled") {
        await this.engine.autoResolve(tx, tenantId, "finance_event", `invoice:${i.id}`, i.status === "paid" ? "Paid" : "Cancelled");
        continue;
      }
      const late = Math.round((Date.parse(today) - Date.parse(i.dueDate)) / 86_400_000);
      if (late <= overdueDays) continue;
      const balance = (Number(i.total) - Number(i.paid)).toFixed(2);
      await this.engine.raise(tx, tenantId, {
        type: "finance_event",
        key: `invoice:${i.id}`,
        once: true,
        rule,
        vendorId: null,
        at: new Date(),
        severity: (late > 60 ? "serious" : late > 30 ? "warning" : undefined) as Severity | undefined,
        title: `Invoice ${i.number} overdue by ${late} days`,
        message: `${i.customer} owes ₹${Number(balance).toLocaleString("en-IN")} on invoice ${i.number}, due ${i.dueDate}.`,
        data: { invoiceId: i.id, balance, overdueDays: late },
      });
    }
  }

  /** Notify the escalation roles of alerts still unacknowledged after the rule's minutes. */
  private async escalate(tx: Transaction): Promise<void> {
    const open = await tx.select().from(alerts).where(and(eq(alerts.status, "open"), isNull(alerts.escalatedAt)));
    if (!open.length) return;
    const allRules = await tx.select().from(alertRules);
    const now = Date.now();
    for (const a of open) {
      const set = resolveRuleSet(allRules, a.vendorId, a.vehicleId);
      const rule = a.type === "custom" ? set.custom.find((c) => c.ruleId === a.ruleId) : set.builtIn[a.type as keyof typeof set.builtIn];
      const esc = rule?.escalation;
      if (!rule || !esc || esc.afterMinutes <= 0 || !esc.roles.length) continue;
      if (now - a.firstDetectedAt.getTime() < esc.afterMinutes * 60_000) continue;
      await this.engine.notify(tx, a, rule, "escalation", esc.roles);
    }
  }
}
