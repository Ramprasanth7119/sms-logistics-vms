import "server-only";
import { DOCUMENT_TYPE_LABELS, FUEL_EVENT_LABELS } from "@vms/contracts";
import { BUILT_IN_RULES, maintenanceStatus, numParam, paymentDaysLeft, reminderCutoff, reminderStage, type Severity, todayIn, tripDelayMinutes, type TripStatus } from "@vms/domain";
import type { AnyBulkWriteOperation } from "mongodb";
import { reminderDays } from "@/server/modules/maintenance/compliance.service";
import { currentOdometers } from "@/server/modules/maintenance/maintenance.service";
import { type DataMode, runAsSystem, runUnauthenticated } from "../../core/context";
import { decryptSecret } from "../../core/crypto";
import { env } from "../../core/env";
import { eventsService, onDomainEvent, relayPendingEvents } from "../../core/events";
import { col, type Doc, sys, tx } from "../../core/mongo";
import { registerJob } from "../../core/scheduler";
import { addDays } from "../../core/tenant-settings";
import { liveBus } from "../tracking/live-bus.service";
import { alertEngine, displayRegistration as reg, resolveRuleSet } from "./alert-engine";
import { PermanentDeliveryError, providers } from "./providers";
import type { AlertDoc, ChannelDoc, DeliveryDoc, RuleDoc } from "./types";

// Port of apps/api/src/worker/{alert-scanner,notification-dispatcher,housekeeping.service,
// outbox-relay.service,domain-events.consumer}.ts as scheduler jobs and an event consumer.

const housekeepingDisabled = () => process.env.HOUSEKEEPING_DISABLED === "true";

// ═════════════════════════════════════ alert scanner ═════════════════════════════════════

const SCAN_INTERVAL_MS = 60_000;
/** Documents and invoices change slowly: scan them at most every 30 minutes. */
const SLOW_SCAN_MS = 30 * 60_000;

const minutesText = (m: number) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`);

const lastSlowScan = new Map<string, number>(); // `${mode}:${tenantId}` → time

const allRules = () => col<RuleDoc>("alert_rules").find({}).toArray();

async function tenantToday(tenantId: string): Promise<string> {
  const tenant = await sys("tenants").findOne({ _id: tenantId }, { projection: { timezone: 1 } });
  return todayIn((tenant?.timezone as string | undefined) ?? "Asia/Kolkata");
}

/**
 * Alerts that come from time passing rather than from a position: GPS offline / delayed, trip
 * delays, fuel anomalies, document expiry, overdue invoices; and escalation of alerts nobody has
 * acknowledged. Runs every minute per organization; every check raises or auto-resolves.
 */
export async function scanAlerts(mode: DataMode, options: { tenantId?: string; slow?: boolean; deadline?: number } = {}): Promise<void> {
  // alert_tenants(): active organizations
  const all = options.tenantId
    ? [options.tenantId]
    : (await runUnauthenticated(() => sys("tenants").find({ status: "active" }, { projection: { _id: 1 } }).toArray(), mode)).map((t) => String(t._id));
  // Start each run at a different organization, so one that runs out of time never starves the last ones.
  const shift = all.length ? Math.floor(Date.now() / SCAN_INTERVAL_MS) % all.length : 0;
  const ids = [...all.slice(shift), ...all.slice(0, shift)];
  for (const tenantId of ids) {
    if (Date.now() >= (options.deadline ?? Infinity)) break;
    const key = `${mode}:${tenantId}`;
    const slow = options.slow ?? Date.now() - (lastSlowScan.get(key) ?? 0) >= SLOW_SCAN_MS;
    await runAsSystem(
      tenantId,
      "Alerts",
      async () => {
        const steps: [string, () => Promise<void>][] = [
          ["rules", () => alertEngine.ensureRules(tenantId)],
          ["gps", () => gps(tenantId)],
          ["trips", () => trips(tenantId)],
          ["fuel", () => fuel(tenantId)],
          ...(slow
            ? ([
                ["documents", () => documents(tenantId)],
                ["finance", () => finance(tenantId)],
                ["maintenance", () => maintenance(tenantId)],
              ] as [string, () => Promise<void>][])
            : []),
          ["escalation", () => escalate()],
        ];
        for (const [name, step] of steps) {
          try {
            await tx(step);
          } catch (err) {
            console.error(`Alert scan step failed (tenant ${tenantId}, step ${name})`, err);
          }
        }
      },
      mode,
    );
    if (slow) lastSlowScan.set(key, Date.now());
  }
}

/** No position for longer than the (per-vehicle) limit: offline; shorter delays: GPS delayed. */
async function gps(tenantId: string): Promise<void> {
  const states = await col("vehicle_states").find({}).toArray();
  const vehicleRows = states.length
    ? await col("vehicles")
        .find({ _id: { $in: states.map((s) => String(s.vehicleId)) }, lifecycleStatus: "active", deletedAt: null }, { projection: { _id: 1, registrationNumber: 1 } })
        .toArray()
    : [];
  const registration = new Map(vehicleRows.map((v) => [String(v._id), String(v.registrationNumber)]));
  const rules = await allRules();
  const now = Date.now();
  for (const s of states) {
    const vehicleId = String(s.vehicleId);
    const registrationNumber = registration.get(vehicleId);
    if (registrationNumber === undefined) continue; // INNER JOIN active, not deleted vehicles
    const vendorId = (s.vendorId as string | null) ?? null;
    const receivedAt = s.receivedAt as Date;
    const lastAt = s.lastAt as Date;
    const set = resolveRuleSet(rules, vendorId, vehicleId).builtIn;
    const silentMin = Math.floor((now - receivedAt.getTime()) / 60_000);
    const offlineAfter = numParam(set.gps_offline.params, "minutes", 60);
    const staleAfter = numParam(set.gps_stale.params, "minutes", 15);
    const base = { vendorId, vehicleId, at: new Date(), latitude: (s.latitude as number | null) ?? null, longitude: (s.longitude as number | null) ?? null, key: vehicleId };
    if (silentMin >= offlineAfter) {
      await alertEngine.autoResolve(tenantId, "gps_stale", vehicleId, "Now offline");
      await alertEngine.raise(tenantId, { ...base, type: "gps_offline", rule: set.gps_offline, title: `GPS offline: ${reg(registrationNumber)}`, message: `No position for ${minutesText(silentMin)} (last ${lastAt.toISOString()}).`, data: { lastAt: lastAt.toISOString(), silentMinutes: silentMin } });
    } else if (silentMin >= staleAfter) {
      await alertEngine.raise(tenantId, { ...base, type: "gps_stale", rule: set.gps_stale, title: `GPS delayed: ${reg(registrationNumber)}`, message: `Positions are ${minutesText(silentMin)} late.`, data: { silentMinutes: silentMin } });
    } else {
      await alertEngine.autoResolve(tenantId, "gps_offline", vehicleId, "Back online");
      await alertEngine.autoResolve(tenantId, "gps_stale", vehicleId, "Positions arriving again");
    }
  }
}

async function trips(tenantId: string): Promise<void> {
  const active = await col("trips").find({ deletedAt: null, status: { $in: ["assigned", "dispatched", "running"] } }).toArray();
  const rules = await allRules();
  const late = new Set<string>();
  for (const t of active) {
    const tripId = String(t._id);
    const vendorId = (t.vendorId as string | null) ?? null;
    const vehicleId = (t.vehicleId as string | null) ?? null;
    const rule = resolveRuleSet(rules, vendorId, vehicleId).builtIn.trip_delay;
    const minutes = tripDelayMinutes({
      status: t.status as TripStatus,
      plannedDepartureAt: t.plannedDepartureAt ?? null,
      expectedArrivalAt: t.expectedArrivalAt ?? null,
      startedAt: t.startedAt ?? null,
      arrivedAt: t.arrivedAt ?? null,
    } as Parameters<typeof tripDelayMinutes>[0]);
    if (minutes < numParam(rule.params, "minutes", 60)) continue;
    late.add(tripId);
    const waiting = t.status !== "running";
    await alertEngine.raise(tenantId, {
      type: "trip_delay",
      key: tripId,
      rule,
      vendorId,
      vehicleId,
      driverId: (t.driverId as string | null) ?? null,
      tripId,
      at: new Date(),
      title: `Trip ${t.code} ${minutesText(minutes)} late`,
      message: waiting ? `Not departed: planned departure was ${minutesText(minutes)} ago.` : `Running ${minutesText(minutes)} past the expected arrival.`,
      data: { delayMinutes: minutes, status: t.status },
    });
  }
  // Delay alerts of trips that finished or caught up.
  const open = await col<AlertDoc>("alerts").find({ type: "trip_delay", status: { $ne: "resolved" } }, { projection: { tripId: 1 } }).toArray();
  for (const a of open) if (a.tripId && !late.has(a.tripId)) await alertEngine.autoResolve(tenantId, "trip_delay", a.tripId, "Trip finished or back on time");
}

/** Each open fuel anomaly record raises one alert; resolving the record resolves it. */
async function fuel(tenantId: string): Promise<void> {
  const since = new Date(Date.now() - 3 * 86_400_000);
  const events = await col("fuel_events").find({ type: { $ne: "refill" }, detectedAt: { $gt: since } }).toArray();
  const vehicleIds = [...new Set(events.map((e) => String(e.vehicleId)))];
  const vehicleRows = vehicleIds.length ? await col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray() : [];
  const labels = FUEL_EVENT_LABELS as Record<string, string>;
  for (const e of events) {
    const vehicle = vehicleRows.find((v) => v._id === e.vehicleId);
    if (!vehicle) continue; // INNER JOIN vehicles
    const id = String(e._id);
    if (e.status !== "open") {
      await alertEngine.autoResolve(tenantId, "fuel_anomaly", id, `Reviewed: ${e.status}`);
      continue;
    }
    const litres = e.deltaLitres ? `${Math.abs(Number(e.deltaLitres)).toFixed(0)} L` : "";
    await alertEngine.raise(tenantId, {
      type: "fuel_anomaly",
      key: id,
      once: true,
      vendorId: (e.vendorId as string | null) ?? null,
      vehicleId: String(e.vehicleId),
      tripId: (e.tripId as string | null) ?? null,
      at: e.detectedAt as Date,
      severity: e.type === "drop" && e.stationary ? "critical" : undefined,
      title: `${labels[e.type as string] ?? "Fuel anomaly"}: ${reg(String(vehicle.registrationNumber))}${litres ? ` (${litres})` : ""}`,
      message: e.type === "drop" ? `Tank level fell ${litres}${e.stationary ? " while the vehicle stood still (possible theft)" : ""}.` : (labels[e.type as string] ?? String(e.type)),
      latitude: (e.latitude as number | null) ?? null,
      longitude: (e.longitude as number | null) ?? null,
      data: { fuelEventId: id, kind: e.type },
    });
  }
}

/**
 * Document reminders (specification 11): one alert per reminder stage (30, 15, 7, 1 days and
 * the expiry day by default, per organization), each replacing the previous one; serious once
 * expired. Renewing the document resolves it.
 */
async function documents(tenantId: string): Promise<void> {
  const today = await tenantToday(tenantId);
  const rules = await allRules();
  const stages = await reminderDays(tenantId);
  const due = await col("documents")
    .find({ isCurrent: 1, deletedAt: null, expiresOn: { $type: "string", $lte: addDays(today, Math.max(...stages)) } })
    .toArray();
  const idsOf = (t: string) => due.filter((d) => d.ownerType === t).map((d) => String(d.ownerId));
  const named = async (name: string, ids: string[], field: string) =>
    ids.length ? (await col(name).find({ _id: { $in: ids } }, { projection: { _id: 1, [field]: 1 } }).toArray()).map((r) => ({ id: String(r._id), name: String(r[field]) })) : [];
  const vRows = await named("vehicles", idsOf("vehicle"), "registrationNumber");
  const dRows = await named("drivers", idsOf("driver"), "name");
  const venRows = await named("vendors", idsOf("vendor"), "name");
  const ownerName = (t: string, id: string) =>
    (t === "vehicle" ? reg(vRows.find((x) => x.id === id)?.name ?? "") : t === "driver" ? dRows.find((x) => x.id === id)?.name : venRows.find((x) => x.id === id)?.name) ?? t;
  const labels = DOCUMENT_TYPE_LABELS as Record<string, string>;
  const current = new Map<string, string>(); // document id → stage
  for (const d of due) {
    const id = String(d._id);
    const ownerType = String(d.ownerType);
    const ownerId = String(d.ownerId);
    const expiresOn = String(d.expiresOn);
    const left = Math.round((Date.parse(expiresOn) - Date.parse(today)) / 86_400_000);
    const stage = reminderStage(left, stages);
    if (!stage) continue;
    current.set(id, stage);
    const vehicleId = ownerType === "vehicle" ? ownerId : null;
    const rule = resolveRuleSet(rules, (d.vendorId as string | null) ?? null, vehicleId).builtIn.document_expiry;
    const expired = stage === "expired";
    const label = labels[d.docType as string] ?? String(d.docType);
    await alertEngine.raise(tenantId, {
      type: "document_expiry",
      key: `${id}:${stage}`,
      once: true,
      rule,
      vendorId: (d.vendorId as string | null) ?? null,
      vehicleId,
      driverId: ownerType === "driver" ? ownerId : null,
      at: new Date(),
      severity: expired ? "serious" : left <= 7 ? "warning" : "info",
      title: `${label} ${expired ? "expired" : left === 0 ? "expires today" : `expires in ${left} day${left === 1 ? "" : "s"}`}: ${ownerName(ownerType, ownerId)}`,
      message: `${label}${d.number ? ` ${d.number}` : ""} ${expired ? "expired on" : "expires on"} ${expiresOn}. Upload the renewed document to clear this alert.`,
      data: { documentId: id, docType: d.docType, expiresOn, ownerType, ownerId, stage },
    });
  }
  // Earlier stages give way to the current one; renewed documents clear.
  const open = await col<AlertDoc>("alerts").find({ type: "document_expiry", status: { $ne: "resolved" } }, { projection: { fingerprint: 1 } }).toArray();
  for (const a of open) {
    const key = a.fingerprint.slice("document_expiry:".length);
    const [docId, stage] = key.split(":");
    const now = current.get(docId!);
    if (now === stage) continue;
    await alertEngine.autoResolve(tenantId, "document_expiry", key, now ? (now === "expired" ? "Expired" : "Next reminder sent") : "Document renewed");
  }
}

/** Maintenance plans due soon (warning) or overdue (serious), by date or distance. */
async function maintenance(tenantId: string): Promise<void> {
  const rows = await col("maintenance_plans").find({ status: "active", deletedAt: null }).toArray();
  if (!rows.length) return;
  const today = await tenantToday(tenantId);
  const vehicleIds = [...new Set(rows.map((r) => String(r.vehicleId)))];
  const odo = await currentOdometers(vehicleIds);
  const regs = await col("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray();
  const rules = await allRules();
  for (const p of rows) {
    const planId = String(p._id);
    const vehicleId = String(p.vehicleId);
    const st = maintenanceStatus(
      { nextDueOn: (p.nextDueOn as string | null) ?? null, nextDueKm: p.nextDueKm == null ? null : Number(p.nextDueKm), remindDays: p.remindDays as number, remindKm: p.remindKm as number },
      today,
      odo.get(vehicleId) ?? null,
    );
    if (st.status === "ok") {
      await alertEngine.autoResolve(tenantId, "maintenance_due", planId, "No longer due");
      continue;
    }
    const vehicle = reg((regs.find((r) => r._id === vehicleId)?.registrationNumber as string | undefined) ?? "");
    const parts = [
      st.daysLeft !== null && (st.daysLeft < 0 ? `${-st.daysLeft} days overdue` : `due in ${st.daysLeft} days`),
      st.kmLeft !== null && (st.kmLeft < 0 ? `${Math.round(-st.kmLeft)} km overdue` : `due in ${Math.round(st.kmLeft)} km`),
    ].filter(Boolean);
    await alertEngine.raise(tenantId, {
      type: "maintenance_due",
      key: planId,
      rule: resolveRuleSet(rules, (p.vendorId as string | null) ?? null, vehicleId).builtIn.maintenance_due,
      vendorId: (p.vendorId as string | null) ?? null,
      vehicleId,
      at: new Date(),
      severity: st.status === "overdue" ? "serious" : "warning",
      title: `${p.name} ${st.status === "overdue" ? "overdue" : "due"}: ${vehicle}`,
      message: `${p.name}: ${parts.join(", ")}. Create a work order from the maintenance page.`,
      data: { planId, daysLeft: st.daysLeft, kmLeft: st.kmLeft },
    });
  }
}

/** Customer invoices overdue by more than the rule's days (one alert per invoice). */
async function finance(tenantId: string): Promise<void> {
  const today = await tenantToday(tenantId);
  const rule = await alertEngine.rule(tenantId, "finance_event", null, null);
  const overdueDays = numParam(rule.params, "overdueDays", BUILT_IN_RULES.finance_event.params.overdueDays as number);
  // Paid or cancelled invoices: only those that still have an open alert need resolving (not every
  // invoice ever paid). An invoice deleted since is resolved too.
  const openAlerts = await col("alerts")
    .find({ tenantId, type: "finance_event", status: { $ne: "resolved" }, fingerprint: { $regex: "^finance_event:invoice:" } }, { projection: { fingerprint: 1 } })
    .toArray();
  const alerted = openAlerts.map((a) => String(a.fingerprint).slice("finance_event:invoice:".length));
  if (alerted.length) {
    const status = new Map((await col("invoices").find({ _id: { $in: alerted } }, { projection: { status: 1 } }).toArray()).map((i) => [String(i._id), String(i.status)]));
    for (const id of alerted) {
      const st = status.get(id);
      if (st === "paid" || st === "cancelled" || st === undefined) await alertEngine.autoResolve(tenantId, "finance_event", `invoice:${id}`, st === "paid" ? "Paid" : st === "cancelled" ? "Cancelled" : "Invoice removed");
    }
  }
  const invoices = await col("invoices").find({ status: { $in: ["issued", "partially_paid"] } }, { projection: { number: 1, customerId: 1, dueDate: 1, total: 1, paid: 1, status: 1 } }).toArray();
  const customerIds = [...new Set(invoices.map((i) => String(i.customerId)))];
  const customers = new Map(
    (customerIds.length ? await col("customers").find({ _id: { $in: customerIds } }, { projection: { _id: 1, name: 1 } }).toArray() : []).map((c) => [String(c._id), c]),
  );
  for (const i of invoices) {
    const customer = customers.get(String(i.customerId));
    if (!customer) continue; // INNER JOIN customers
    const id = String(i._id);
    const dueDate = String(i.dueDate);
    const late = Math.round((Date.parse(today) - Date.parse(dueDate)) / 86_400_000);
    if (late <= overdueDays) continue;
    const balance = (Number(i.total) - Number(i.paid)).toFixed(2);
    await alertEngine.raise(tenantId, {
      type: "finance_event",
      key: `invoice:${id}`,
      once: true,
      rule,
      vendorId: null,
      at: new Date(),
      severity: (late > 60 ? "serious" : late > 30 ? "warning" : undefined) as Severity | undefined,
      title: `Invoice ${i.number} overdue by ${late} days`,
      message: `${customer.name} owes ₹${Number(balance).toLocaleString("en-IN")} on invoice ${i.number}, due ${dueDate}.`,
      data: { invoiceId: id, balance, overdueDays: late },
    });
  }
  await tripPaymentsDue(tenantId, today, rule);
}

/**
 * Billed trips with 3 days or fewer left before their due date (overdue ones too): one in-app
 * notification per trip per day (the key carries the date; `once` makes a repeat scan a no-op).
 */
async function tripPaymentsDue(tenantId: string, today: string, rule: Awaited<ReturnType<typeof alertEngine.rule>>): Promise<void> {
  const due = await col("trips")
    .find({ "billing.status": "billed", "billing.dueDate": { $lte: reminderCutoff(today) }, deletedAt: null }, { projection: { code: 1, vendorId: 1, customerId: 1, billing: 1 } })
    .toArray();
  for (const t of due) {
    const b = t.billing as { dueDate: string; invoiceNumber: string | null };
    const left = paymentDaysLeft(b.dueDate, today);
    await alertEngine.raise(tenantId, {
      type: "finance_event",
      key: `trip-due:${t._id}:${today}`,
      once: true,
      rule,
      vendorId: (t.vendorId as string | null) ?? null,
      tripId: t._id as string,
      at: new Date(),
      severity: left < 0 ? "warning" : undefined,
      title: left < 0 ? `Trip ${t.code} payment overdue by ${-left} days` : left === 0 ? `Trip ${t.code} payment due today` : `Trip ${t.code} payment due in ${left} days`,
      message: `${b.invoiceNumber ? `Invoice ${b.invoiceNumber}` : "Bill"} for trip ${t.code} is due ${b.dueDate}. Mark the trip Paid once the money arrives.`,
      data: { tripId: t._id, dueDate: b.dueDate, daysLeft: left },
      link: `/trips/view?id=${t._id}`,
    });
  }
}

/** Notify the escalation roles of alerts still unacknowledged after the rule's minutes. */
async function escalate(): Promise<void> {
  const open = await col<AlertDoc>("alerts").find({ status: "open", escalatedAt: null }).toArray();
  if (!open.length) return;
  const rules = await allRules();
  const now = Date.now();
  for (const a of open) {
    const set = resolveRuleSet(rules, a.vendorId, a.vehicleId);
    const rule = a.type === "custom" ? set.custom.find((c) => c.ruleId === a.ruleId) : set.builtIn[a.type as keyof typeof set.builtIn];
    const esc = rule?.escalation;
    if (!rule || !esc || esc.afterMinutes <= 0 || !esc.roles.length) continue;
    if (now - a.firstDetectedAt.getTime() < esc.afterMinutes * 60_000) continue;
    await alertEngine.notify(a, rule, "escalation", esc.roles);
  }
}

registerJob({
  name: "alert-scanner",
  everyMs: SCAN_INTERVAL_MS,
  run: (mode, deadline) => (housekeepingDisabled() ? Promise.resolve() : scanAlerts(mode, { deadline })),
});

// ═════════════════════════════════ notification dispatcher ═════════════════════════════════

export const MAX_DELIVERY_ATTEMPTS = 5;
const DISPATCH_INTERVAL_MS = 2000;

/** 30 s, 1, 2, 4 … minutes between attempts, at most 30 minutes. */
export const retryDelayMs = (attempts: number) => Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));

/**
 * Port of notification_claim(): claim one due delivery across organizations (several processes may
 * run). A delivery stuck in 'sending' (process crashed) is claimed again after five minutes.
 * One atomic findOneAndUpdate on the raw collection replaces UPDATE … FOR UPDATE SKIP LOCKED.
 */
async function claimDelivery(): Promise<DeliveryDoc | null> {
  const coll = await sys<DeliveryDoc>("notification_deliveries").raw();
  const now = new Date();
  return coll.findOneAndUpdate(
    {
      $or: [
        { status: { $in: ["queued", "retrying"] }, nextAttemptAt: { $lte: now } },
        { status: "sending", updatedAt: { $lt: new Date(now.getTime() - 5 * 60_000) } },
      ],
    },
    { $set: { status: "sending", updatedAt: now }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
  );
}

/**
 * Sends queued notifications (specification 10, "notification reliability"): claims due deliveries
 * across organizations, sends each through its channel's provider and records sent / retrying /
 * failed with the provider's message id and error. In-app deliveries are delivered at once and
 * pushed to the user's open browser tabs.
 */
export async function dispatchNotifications(mode: DataMode, batch = 50, deadline = Infinity): Promise<{ sent: number; failed: number; retrying: number }> {
  const totals = { sent: 0, failed: 0, retrying: 0 };
  for (;;) {
    if (Date.now() >= deadline) return totals;
    let claimed = 0;
    for (; claimed < batch; claimed++) {
      const row = await runUnauthenticated(() => claimDelivery(), mode);
      if (!row) break;
      const outcome = await runAsSystem(row.tenantId, "Notifications", () => deliver(row._id, row.attempts), mode);
      totals[outcome] += 1;
    }
    if (claimed < batch) return totals;
  }
}

async function deliver(id: string, attempts: number): Promise<"sent" | "failed" | "retrying"> {
  const deliveries = col<DeliveryDoc>("notification_deliveries");
  const d = await deliveries.findOne({ _id: id });
  if (!d) return "failed";
  if (d.channel === "in_app") {
    await deliveries.updateOne({ _id: id }, { $set: { status: "delivered", sentAt: new Date(), deliveredAt: new Date(), provider: "in_app", error: null } });
    await liveBus.publish({ tenantId: d.tenantId, vendorId: null, userId: d.userId, message: { type: "notification", id: d._id, alertId: d.alertId, link: d.link ?? null, body: d.body, title: d.title, severity: d.severity } });
    return "sent";
  }
  const channel = d.channel as "email" | "telegram" | "whatsapp";
  try {
    const setup = await col<ChannelDoc>("notification_channels").findOne({ tenantId: d.tenantId, channel });
    if (setup && !setup.enabled) throw new PermanentDeliveryError(`${channel} notifications are switched off`);
    const secret = setup?.secret ? decryptSecret(setup.secret, env().DATA_ENCRYPTION_KEY) : null;
    const result = await providers[channel].send(
      { address: d.address ?? "", title: d.title, body: d.body, severity: d.severity, link: d.alertId ? `${env().WEB_APP_URL}/alerts/?id=${d.alertId}` : null },
      { config: (setup?.config as Record<string, unknown>) ?? {}, secret },
    );
    await deliveries.updateOne({ _id: id }, { $set: { status: "sent", sentAt: new Date(), provider: result.provider, providerMessageId: result.messageId, error: null } });
    return "sent";
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const failed = err instanceof PermanentDeliveryError || attempts >= MAX_DELIVERY_ATTEMPTS;
    await tx(async () => {
      await deliveries.updateOne(
        { _id: id },
        { $set: failed ? { status: "failed", error: message } : { status: "retrying", error: message, nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)) } },
      );
      if (failed) {
        const alert = d.alertId ? await col<AlertDoc>("alerts").findOne({ _id: d.alertId }, { projection: { vendorId: 1 } }) : null;
        await eventsService.emit({ type: "notification.failed", aggregateType: "notification", aggregateId: id, vendorId: alert?.vendorId ?? null, payload: { deliveryId: id, channel, error: message } });
      }
    });
    console.warn(failed ? "Notification failed" : "Notification will be retried", { deliveryId: id, channel, attempts, err: message });
    return failed ? "failed" : "retrying";
  }
}

registerJob({
  name: "notification-dispatcher",
  everyMs: DISPATCH_INTERVAL_MS,
  run: (mode, deadline) => (housekeepingDisabled() ? Promise.resolve() : dispatchNotifications(mode, 50, deadline)),
});

// ═════════════════════════════════════ housekeeping ═════════════════════════════════════

const HOUSEKEEPING_INTERVAL_MS = 60 * 60 * 1000;
/** Offline sync: deletions and mutation records are kept this long. */
const SYNC_TOMBSTONE_AGE_MS = 90 * 86_400_000;

/**
 * Port of sync_compact(interval '90 days'):
 *  1. a change superseded by a later one for the same entity (and vendor) is removed;
 *  2. deletions older than the age are removed, and sync_counters.prunedBefore records the highest
 *     removed seq so devices whose cursor is older resynchronize;
 *  3. records of applied mutations older than the age are removed.
 * Returns the number of superseded changes removed.
 */
async function syncCompact(): Promise<number> {
  const log = sys("sync_change_log");
  let superseded = 0;
  const groups = await log.aggregate<{ _id: { tenantId: string; entity: string; entityId: string; vendorId: string | null }; maxSeq: number }>(
    [
      { $group: { _id: { tenantId: "$tenantId", entity: "$entity", entityId: "$entityId", vendorId: { $ifNull: ["$vendorId", null] } }, maxSeq: { $max: "$seq" }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
      { $project: { maxSeq: 1 } },
    ],
    { allowDiskUse: true },
  );
  for (let i = 0; i < groups.length; i += 1000) {
    const ops: AnyBulkWriteOperation<Doc>[] = groups.slice(i, i + 1000).map((g) => ({
      deleteMany: { filter: { tenantId: g._id.tenantId, entity: g._id.entity, entityId: g._id.entityId, vendorId: g._id.vendorId, seq: { $lt: g.maxSeq } } },
    }));
    const res = await log.bulkWrite(ops);
    superseded += res?.deletedCount ?? 0;
  }

  const cutoff = new Date(Date.now() - SYNC_TOMBSTONE_AGE_MS);
  const gone = await log.aggregate<{ _id: string; maxSeq: number }>([{ $match: { op: "delete", changedAt: { $lt: cutoff } } }, { $group: { _id: "$tenantId", maxSeq: { $max: "$seq" } } }]);
  for (const g of gone) {
    await log.deleteMany({ tenantId: g._id, op: "delete", changedAt: { $lt: cutoff }, seq: { $lte: g.maxSeq } });
    await sys("sync_counters").updateOne({ _id: g._id }, { $max: { prunedBefore: g.maxSeq } });
  }

  await sys("sync_mutations").deleteMany({ receivedAt: { $lt: cutoff } });
  return superseded;
}

/** Purges expired short-lived security artefacts and compacts the sync log. Runs hourly. */
export async function housekeeping(): Promise<Record<string, number>> {
  const dayAgo = new Date(Date.now() - 86_400_000);
  const result: Record<string, number> = {};
  result.otpChallenges = (await sys("otp_challenges").deleteMany({ expiresAt: { $lt: dayAgo } })).deletedCount;
  result.passwordTokens = (await sys("password_tokens").deleteMany({ expiresAt: { $lt: dayAgo } })).deletedCount;
  result.refreshTokens = (await sys("refresh_tokens").deleteMany({ expiresAt: { $lt: dayAgo } })).deletedCount;
  result.idempotencyKeys = (await sys("idempotency_keys").deleteMany({ expiresAt: { $lt: new Date() } })).deletedCount;
  // Offline sync: compact the change log; drop deletions and mutation records after 90 days.
  result.syncChanges = await syncCompact();
  console.log("Housekeeping complete", result);
  return result;
}

registerJob({
  name: "housekeeping",
  everyMs: HOUSEKEEPING_INTERVAL_MS,
  run: (mode) => (housekeepingDisabled() ? Promise.resolve() : runUnauthenticated(() => housekeeping(), mode)),
});

// ═════════════════════════════════════ outbox relay ═════════════════════════════════════

/** Retries outbox events whose in-process dispatch did not complete (the old BullMQ relay). */
registerJob({
  name: "outbox-relay",
  everyMs: 30_000,
  run: (mode, deadline) => (process.env.OUTBOX_RELAY_DISABLED === "true" ? Promise.resolve() : relayPendingEvents(mode, deadline)),
});

// ═════════════════════════════════════ domain events ═════════════════════════════════════

/** The worker's built-in subscriber: logs every domain event. */
onDomainEvent("event-log", () => true, async (event) => {
  if (["info", "debug", "trace"].includes(env().LOG_LEVEL)) console.log("domain event", { eventId: event.eventId, type: event.type, tenantId: event.tenantId });
});
