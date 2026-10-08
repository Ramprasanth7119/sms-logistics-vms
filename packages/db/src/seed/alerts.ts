import { BUILT_IN_RULES, BUILT_IN_TYPES, uuidv7 } from "@vms/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../client";
import { alertRules, alerts, geofences, memberships, notificationChannels, notificationDeliveries, notificationTargets, roles, trips, users, vehicles, vendors } from "../schema";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

const reg = (r: string) => r.replace(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/, "$1 $2 $3 $4").replace(/\s+/g, " ");

export interface AlertSeedResult {
  created: boolean;
  alerts: number;
}

/**
 * Alert rules (built-in defaults plus a demo custom rule and a vendor override), a demo WhatsApp
 * destination on the mock provider, and two weeks of alert history. Idempotent.
 */
export async function seedAlerts(db: Database, tenantId: string, now = new Date()): Promise<AlertSeedResult> {
  const existing = await db.select({ id: alertRules.id }).from(alertRules).where(eq(alertRules.tenantId, tenantId)).limit(1);
  if (existing.length) return { created: false, alerts: 0 };
  const r = rng([...tenantId].reduce((h, c) => (Math.imul(h, 37) + c.charCodeAt(0)) >>> 0, 7070));

  return db.transaction(async (tx) => {
    const ruleIds = {} as Record<string, string>;
    for (const type of BUILT_IN_TYPES) {
      const d = BUILT_IN_RULES[type];
      ruleIds[type] = uuidv7();
      await tx.insert(alertRules).values({ id: ruleIds[type]!, tenantId, type, name: d.label, enabled: d.enabled, severity: d.severity, params: d.params, channels: d.channels, recipients: d.recipients, cooldownMinutes: d.cooldownMinutes, escalation: d.escalation });
    }
    const nightRule = uuidv7();
    await tx.insert(alertRules).values({
      id: nightRule,
      tenantId,
      type: "custom",
      name: "Night driving",
      enabled: true,
      severity: "warning",
      conditions: [
        { metric: "speedKph", op: "gt", value: 20 },
        { metric: "localHour", op: "between", value: [23, 4] },
      ],
      forSeconds: 300,
      channels: ["in_app"],
      recipients: { roles: ["tenant_admin", "operations_manager", "vendor_admin"], userIds: [] },
      cooldownMinutes: 60,
    });

    const fleet = await tx.select({ id: vehicles.id, vendorId: vehicles.vendorId, registration: vehicles.registrationNumber }).from(vehicles).where(and(eq(vehicles.tenantId, tenantId), isNull(vehicles.deletedAt)));
    if (!fleet.length) return { created: true, alerts: 0 };
    // Milk tankers have a lower speed limit.
    const milkVendor = (await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.tenantId, tenantId), eq(vendors.code, "MILK"))))[0]?.id;
    if (milkVendor) await tx.insert(alertRules).values({ id: uuidv7(), tenantId, parentId: ruleIds.overspeed!, type: "overspeed", vendorId: milkVendor, params: { speedKph: 60 } });

    // WhatsApp on the mock provider, so the delivery log shows something in the demo.
    await tx.insert(notificationChannels).values({ id: uuidv7(), tenantId, channel: "whatsapp", enabled: true, config: { provider: "mock", templateName: "vms_alert", language: "en" } });
    await tx.insert(notificationTargets).values({ id: uuidv7(), tenantId, channel: "whatsapp", name: "Control room (demo, mock provider)", address: "+919800000099", minSeverity: "serious" });

    const tripRows = await tx.select({ id: trips.id, code: trips.code, vehicleId: trips.vehicleId, driverId: trips.driverId, completedAt: trips.completedAt }).from(trips).where(and(eq(trips.tenantId, tenantId), eq(trips.status, "completed")));
    const fences = await tx.select({ id: geofences.id, name: geofences.name }).from(geofences).where(eq(geofences.tenantId, tenantId));
    const recipients = await tx
      .select({ id: users.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .where(and(eq(memberships.tenantId, tenantId), inArray(roles.key, ["tenant_admin", "operations_manager"])));

    const kinds = [
      { type: "overspeed", weight: 30 },
      { type: "trip_delay", weight: 14 },
      { type: "geofence_dwell", weight: 12 },
      { type: "driver_event", weight: 12 },
      { type: "low_fuel", weight: 8 },
      { type: "gps_offline", weight: 10 },
      { type: "trip_deviation", weight: 5 },
      { type: "custom", weight: 4 },
      { type: "geofence_entry", weight: 2 },
    ] as const;
    const bag = kinds.flatMap((k) => Array<string>(k.weight).fill(k.type));
    const rows: (typeof alerts.$inferInsert)[] = [];
    const deliveries: (typeof notificationDeliveries.$inferInsert)[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 160; i++) {
      const type = r.pick(bag);
      const v = r.pick(fleet);
      const vehicle = reg(v.registration);
      const ageMin = r.int(5, 14 * 24 * 60);
      const at = new Date(now.getTime() - ageMin * 60_000);
      const trip = tripRows.length ? r.pick(tripRows) : null;
      const fence = fences.length ? r.pick(fences) : null;
      let title = "";
      let message = "";
      let severity = BUILT_IN_RULES[type as keyof typeof BUILT_IN_RULES]?.severity ?? "warning";
      let data: Record<string, unknown> = {};
      let key = v.id;
      switch (type) {
        case "overspeed": {
          const speed = r.int(84, 112);
          title = `Overspeed: ${vehicle} at ${speed} km/h`;
          message = `Above 80 km/h for 30 s or more${trip ? ` on trip ${trip.code}` : ""}.`;
          data = { limitKph: 80, maxSpeedKph: speed };
          break;
        }
        case "trip_delay": {
          const late = r.int(65, 240);
          key = trip?.id ?? v.id;
          title = `Trip ${trip?.code ?? ""} ${late >= 120 ? `${Math.round(late / 60)} h` : `${late} min`} late`;
          message = `Running ${late} min past the expected arrival.`;
          data = { delayMinutes: late };
          break;
        }
        case "geofence_dwell": {
          const mins = r.int(45, 180);
          key = `${v.id}:${fence?.id}`;
          title = `${vehicle} waiting at ${fence?.name ?? "customer site"}`;
          message = `Inside ${fence?.name ?? "the geofence"} for ${mins} min.`;
          data = { geofence: fence?.name, durationS: mins * 60 };
          break;
        }
        case "driver_event": {
          const ev = r.pick(["harsh_braking", "harsh_braking", "harsh_acceleration", "harsh_cornering", "sos"] as const);
          const label = { harsh_braking: "Harsh braking", harsh_acceleration: "Harsh acceleration", harsh_cornering: "Harsh cornering", sos: "SOS pressed" }[ev];
          key = `${v.id}:${ev}`;
          severity = ev === "sos" ? "critical" : "warning";
          title = `${label}: ${vehicle}`;
          message = `${label} at ${r.int(20, 70)} km/h.`;
          data = { event: ev };
          break;
        }
        case "low_fuel":
          title = `Low fuel: ${vehicle} at ${r.int(8, 14)}%`;
          message = "Tank below 15%.";
          break;
        case "gps_offline": {
          const mins = r.int(70, 600);
          title = `GPS offline: ${vehicle}`;
          message = `No position for ${Math.round(mins / 60)} h.`;
          data = { silentMinutes: mins };
          break;
        }
        case "trip_deviation":
          key = trip?.id ?? v.id;
          title = `${vehicle} off route on ${trip?.code ?? "trip"}`;
          message = `${r.int(16, 40)}.${r.int(0, 9)} km away from the planned route (limit 15 km).`;
          break;
        case "custom":
          title = `Night driving: ${vehicle}`;
          message = "Rule \"Night driving\" held for 300 s.";
          break;
        case "geofence_entry":
          key = `${v.id}:${fence?.id}`;
          severity = "critical";
          title = `${vehicle} entered restricted zone ${fence?.name ?? "No-entry zone"}`;
          message = "Unauthorized entry.";
          break;
      }
      const fingerprint = type === "custom" ? `custom:${nightRule}:${key}` : `${type}:${key}`;
      // Recent ones may still be open; older ones are resolved (most automatically).
      const open = ageMin < 36 * 60 && r.chance(0.45) && !seen.has(fingerprint);
      if (open) seen.add(fingerprint);
      const acknowledged = open && r.chance(0.35);
      const id = uuidv7();
      const resolvedAt = open ? null : new Date(at.getTime() + r.int(3, 180) * 60_000);
      rows.push({
        id,
        tenantId,
        vendorId: v.vendorId,
        vehicleId: v.id,
        tripId: ["trip_delay", "trip_deviation"].includes(type) ? (trip?.id ?? null) : null,
        driverId: ["trip_delay", "trip_deviation"].includes(type) ? (trip?.driverId ?? null) : null,
        ruleId: type === "custom" ? nightRule : ruleIds[type]!,
        type,
        severity,
        title,
        message,
        fingerprint,
        status: open ? (acknowledged ? "acknowledged" : "open") : "resolved",
        occurrences: r.chance(0.2) ? r.int(2, 5) : 1,
        firstDetectedAt: at,
        lastDetectedAt: at,
        lastNotifiedAt: at,
        acknowledgedAt: acknowledged || !open ? new Date(at.getTime() + r.int(1, 20) * 60_000) : null,
        acknowledgedBy: acknowledged || !open ? (recipients[0]?.id ?? null) : null,
        resolvedAt,
        resolution: open ? null : r.pick(["Back under the speed limit", "Trip finished or back on time", "Left the geofence", "Back online", "Called the driver: road works", "Refuelled", "Back on route"]),
        data,
      });
      for (const u of recipients) {
        deliveries.push({ id: uuidv7(), tenantId, alertId: id, kind: "alert", channel: "in_app", userId: u.id, title, body: message, severity, status: "delivered", attempts: 1, provider: "in_app", sentAt: at, deliveredAt: at, readAt: open && r.chance(0.5) ? null : at, nextAttemptAt: at, createdAt: at });
      }
      if (severity === "serious" || severity === "critical") {
        deliveries.push({ id: uuidv7(), tenantId, alertId: id, kind: "alert", channel: "whatsapp", address: "+919800000099", title, body: message, severity, status: r.chance(0.92) ? "delivered" : "failed", attempts: 1, provider: "whatsapp", providerMessageId: `mock.${id}`, sentAt: at, deliveredAt: at, nextAttemptAt: at, createdAt: at });
      }
    }
    for (let i = 0; i < rows.length; i += 200) await tx.insert(alerts).values(rows.slice(i, i + 200));
    for (let i = 0; i < deliveries.length; i += 400) await tx.insert(notificationDeliveries).values(deliveries.slice(i, i + 400));
    return { created: true, alerts: rows.length };
  });
}
