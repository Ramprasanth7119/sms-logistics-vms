import { Injectable } from "@nestjs/common";
import { alertRules, alerts, memberships, membershipVendors, notificationChannels, notificationDeliveries, notificationTargets, roles, tenants, type Transaction, users } from "@vms/db";
import {
  type AlertType,
  atLeast,
  BUILT_IN_RULES,
  BUILT_IN_TYPES,
  type BuiltInAlertType,
  type Condition,
  cooledDown,
  type EffectiveRule,
  mergeRule,
  type NotifyChannel,
  type QuietHours,
  quietHoursEnd,
  type RuleLayer,
  type Severity,
  severityRank,
  uuidv7,
} from "@vms/domain";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { EventsService } from "../events/events.service";

type RuleRow = typeof alertRules.$inferSelect;
type AlertRow = typeof alerts.$inferSelect;

export interface ResolvedRule extends EffectiveRule {
  /** The base rule (null when the organization has not got its base rules yet: defaults apply). */
  ruleId: string | null;
  name: string;
}

export interface CustomRule extends ResolvedRule {
  ruleId: string;
  conditions: Condition[];
  forSeconds: number;
}

/** The rules as they apply to one vehicle (or to the organization when no vehicle is given). */
export interface RuleSet {
  builtIn: Record<BuiltInAlertType, ResolvedRule>;
  custom: CustomRule[];
}

export interface RaiseInput {
  type: AlertType;
  /** Distinguishes this occurrence: vehicle id, vehicle + geofence, document + stage, … */
  key: string;
  vendorId: string | null;
  vehicleId?: string | null;
  driverId?: string | null;
  tripId?: string | null;
  at: Date;
  title: string;
  message: string;
  /** Overrides the rule's severity (e.g. SOS, restricted zones, expired documents). */
  severity?: Severity;
  latitude?: number | null;
  longitude?: number | null;
  data?: Record<string, unknown>;
  /** Raise at most once for this fingerprint, ever (e.g. one alert per fuel anomaly record). */
  once?: boolean;
  /** Rule already resolved by the caller (telemetry resolves all rules once per vehicle). */
  rule?: ResolvedRule;
}

const ROLE_ANY = "*";

/** "MH12AB1234" → "MH 12 AB 1234" for alert titles. */
export const displayRegistration = (r: string) => r.replace(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/, "$1 $2 $3 $4").replace(/\s+/g, " ");

export const fingerprintOf = (type: AlertType, key: string, ruleId?: string | null) => (type === "custom" ? `custom:${ruleId}:${key}` : `${type}:${key}`);

/**
 * Turns detections into alerts and queued notifications (specification 10): rule lookup down the
 * global → vendor → vehicle hierarchy, one open alert per fingerprint, cooldown before notifying a
 * repeat, a short reopen window instead of a new alert after resolving, quiet hours, and recipient
 * resolution (users by role and vendor scope, plus mapped Telegram / WhatsApp / email targets).
 * Runs inside the caller's transaction, in a system or tenant-scope context.
 */
@Injectable()
export class AlertEngine {
  constructor(private readonly events: EventsService) {}

  /** Create the organization's base rules from the built-in defaults (idempotent). */
  async ensureRules(tx: Transaction, tenantId: string): Promise<void> {
    const have = await tx
      .select({ type: alertRules.type })
      .from(alertRules)
      .where(and(eq(alertRules.tenantId, tenantId), isNull(alertRules.parentId), ne(alertRules.type, "custom")));
    const missing = BUILT_IN_TYPES.filter((t) => !have.some((h) => h.type === t));
    if (!missing.length) return;
    await tx
      .insert(alertRules)
      .values(
        missing.map((type) => {
          const d = BUILT_IN_RULES[type];
          return { id: uuidv7(), tenantId, type, name: d.label, enabled: d.enabled, severity: d.severity, params: d.params, channels: d.channels, recipients: d.recipients, cooldownMinutes: d.cooldownMinutes, escalation: d.escalation };
        }),
      )
      .onConflictDoNothing();
  }

  /** Effective rules for a vehicle of a vendor (or for the vendor / organization). */
  async rulesFor(tx: Transaction, tenantId: string, vendorId: string | null, vehicleId: string | null): Promise<RuleSet> {
    const rows = await tx
      .select()
      .from(alertRules)
      .where(
        and(
          eq(alertRules.tenantId, tenantId),
          or(isNull(alertRules.vendorId), vendorId ? eq(alertRules.vendorId, vendorId) : sql`false`),
          or(isNull(alertRules.vehicleId), vehicleId ? eq(alertRules.vehicleId, vehicleId) : sql`false`),
        ),
      );
    return resolveRuleSet(rows, vendorId, vehicleId);
  }

  async rule(tx: Transaction, tenantId: string, type: BuiltInAlertType, vendorId: string | null, vehicleId: string | null): Promise<ResolvedRule> {
    return (await this.rulesFor(tx, tenantId, vendorId, vehicleId)).builtIn[type];
  }

  /**
   * Record a detection. Returns the alert (new, repeated or reopened), or null when the rule is
   * off or the detection was already handled (once).
   */
  async raise(tx: Transaction, tenantId: string, input: RaiseInput): Promise<AlertRow | null> {
    const rule = input.rule ?? (input.type === "custom" ? null : await this.rule(tx, tenantId, input.type as BuiltInAlertType, input.vendorId, input.vehicleId ?? null));
    if (!rule || !rule.enabled) return null;
    const fingerprint = fingerprintOf(input.type, input.key, rule.ruleId);
    const severity = input.severity ?? rule.severity;
    const now = new Date();

    const open = (await tx.select().from(alerts).where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, fingerprint), ne(alerts.status, "resolved"))).for("update"))[0];
    if (open) {
      const notify = rule.cooldownMinutes > 0 && cooledDown(open.lastNotifiedAt, rule.cooldownMinutes, now);
      const [updated] = await tx
        .update(alerts)
        .set({
          occurrences: sql`${alerts.occurrences} + 1`,
          lastDetectedAt: input.at,
          severity: severityRank(severity) > severityRank(open.severity as Severity) ? severity : open.severity,
          title: input.title,
          message: input.message,
          data: { ...(open.data as object), ...(input.data ?? {}) },
          latitude: input.latitude ?? open.latitude,
          longitude: input.longitude ?? open.longitude,
          version: sql`${alerts.version} + 1`,
        })
        .where(eq(alerts.id, open.id))
        .returning();
      if (notify) await this.notify(tx, updated!, rule, "repeat");
      return updated!;
    }
    if (input.once) {
      const seen = await tx.select({ id: alerts.id }).from(alerts).where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, fingerprint))).limit(1);
      if (seen.length) return null;
    }
    // Flapping (offline → online → offline): reopen a recently resolved alert instead of a new one.
    if (rule.cooldownMinutes > 0) {
      const recent = (
        await tx
          .select()
          .from(alerts)
          .where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, fingerprint), gt(alerts.resolvedAt, new Date(now.getTime() - rule.cooldownMinutes * 60_000))))
          .orderBy(desc(alerts.resolvedAt))
          .limit(1)
          .for("update")
      )[0];
      if (recent) {
        const [reopened] = await tx
          .update(alerts)
          .set({
            status: "open",
            occurrences: sql`${alerts.occurrences} + 1`,
            lastDetectedAt: input.at,
            severity,
            title: input.title,
            message: input.message,
            data: { ...(recent.data as object), ...(input.data ?? {}) },
            acknowledgedAt: null,
            acknowledgedBy: null,
            resolvedAt: null,
            resolvedBy: null,
            resolution: null,
            version: sql`${alerts.version} + 1`,
          })
          .where(eq(alerts.id, recent.id))
          .returning();
        if (cooledDown(recent.lastNotifiedAt, rule.cooldownMinutes, now)) await this.notify(tx, reopened!, rule, "repeat");
        return reopened!;
      }
    }

    const id = uuidv7();
    const [created] = await tx
      .insert(alerts)
      .values({
        id,
        tenantId,
        vendorId: input.vendorId,
        vehicleId: input.vehicleId ?? null,
        driverId: input.driverId ?? null,
        tripId: input.tripId ?? null,
        ruleId: rule.ruleId,
        type: input.type,
        severity,
        title: input.title,
        message: input.message,
        fingerprint,
        firstDetectedAt: input.at,
        lastDetectedAt: input.at,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        data: input.data ?? {},
      })
      .onConflictDoNothing()
      .returning();
    if (!created) return null; // a concurrent detection created it
    await this.notify(tx, created, rule, "alert");
    await this.events.emit(tx, {
      type: "alert.created",
      aggregateType: "alert",
      aggregateId: id,
      vendorId: input.vendorId,
      payload: { alertId: id, type: input.type, severity, vehicleId: input.vehicleId ?? null, title: input.title },
    });
    return created;
  }

  /** Close open alerts of a fingerprint because the condition cleared (e.g. "back online"). */
  async autoResolve(tx: Transaction, tenantId: string, type: AlertType, key: string, reason: string, ruleId?: string | null): Promise<number> {
    const fingerprint = fingerprintOf(type, key, ruleId);
    const rows = await tx
      .update(alerts)
      .set({ status: "resolved", resolvedAt: new Date(), resolution: reason, version: sql`${alerts.version} + 1` })
      .where(and(eq(alerts.tenantId, tenantId), eq(alerts.fingerprint, fingerprint), ne(alerts.status, "resolved")))
      .returning({ id: alerts.id, vendorId: alerts.vendorId });
    for (const r of rows) {
      await this.events.emit(tx, { type: "alert.resolved", aggregateType: "alert", aggregateId: r.id, vendorId: r.vendorId, payload: { alertId: r.id, automatic: true, reason } });
    }
    return rows.length;
  }

  /**
   * Queue the messages for an alert: in-app to each recipient user, email to users and mapped
   * mailboxes, Telegram and WhatsApp to mapped chats / numbers. A channel that is not set up is
   * recorded as skipped so the gap is visible in the delivery log.
   */
  async notify(tx: Transaction, alert: AlertRow, rule: ResolvedRule, kind: "alert" | "repeat" | "escalation", roleOverride?: string[]): Promise<number> {
    const severity = alert.severity as Severity;
    const recipients = await this.recipientUsers(tx, alert.tenantId, alert.vendorId, roleOverride ?? rule.recipients.roles, roleOverride ? [] : rule.recipients.userIds);
    const channelRows = await tx.select().from(notificationChannels).where(eq(notificationChannels.tenantId, alert.tenantId));
    const ready = (c: NotifyChannel): string | null => {
      if (c === "in_app") return null;
      const row = channelRows.find((r) => r.channel === c);
      if (c === "email") return row && !row.enabled ? "Email notifications are switched off" : null;
      if (!row || !row.enabled) return `${c === "telegram" ? "Telegram" : "WhatsApp"} is not set up`;
      if (!row.secret && (c === "telegram" || (row.config as { provider?: string }).provider !== "mock")) return `${c === "telegram" ? "Telegram bot token" : "WhatsApp access token"} missing`;
      return null;
    };
    const targets = await tx
      .select()
      .from(notificationTargets)
      .where(
        and(
          eq(notificationTargets.tenantId, alert.tenantId),
          eq(notificationTargets.enabled, true),
          or(
            and(isNull(notificationTargets.vendorId), isNull(notificationTargets.vehicleId)),
            alert.vendorId ? and(eq(notificationTargets.vendorId, alert.vendorId), isNull(notificationTargets.vehicleId)) : sql`false`,
            alert.vehicleId ? eq(notificationTargets.vehicleId, alert.vehicleId) : sql`false`,
          ),
        ),
      );
    const [tenant] = await tx.select({ timezone: tenants.timezone, settings: tenants.settings }).from(tenants).where(eq(tenants.id, alert.tenantId));
    const quiet = ((tenant?.settings as { notifications?: { quietHours?: QuietHours | null } } | null)?.notifications?.quietHours ?? null) as QuietHours | null;
    const now = new Date();
    const holdUntil = quietHoursEnd(quiet, severity, now, tenant?.timezone ?? "Asia/Kolkata");
    const prefix = kind === "escalation" ? "Escalated: " : kind === "repeat" ? "Still active: " : "";
    const rows: (typeof notificationDeliveries.$inferInsert)[] = [];
    const add = (channel: NotifyChannel, to: { userId?: string; targetId?: string; address?: string | null }) => {
      const skipped = ready(channel);
      rows.push({
        id: uuidv7(),
        tenantId: alert.tenantId,
        alertId: alert.id,
        kind,
        channel,
        userId: to.userId ?? null,
        targetId: to.targetId ?? null,
        address: to.address ?? null,
        title: `${prefix}${alert.title}`,
        body: alert.message,
        severity,
        status: skipped ? "skipped" : "queued",
        error: skipped,
        nextAttemptAt: channel !== "in_app" && holdUntil ? holdUntil : now,
      });
    };
    const seen = new Set<string>();
    for (const channel of rule.channels) {
      if (channel === "in_app") for (const u of recipients) add("in_app", { userId: u.id });
      if (channel === "email") {
        for (const u of recipients) {
          if (u.email && !seen.has(`email:${u.email.toLowerCase()}`)) {
            seen.add(`email:${u.email.toLowerCase()}`);
            add("email", { userId: u.id, address: u.email });
          }
        }
      }
      for (const t of targets.filter((x) => x.channel === channel && atLeast(severity, x.minSeverity as Severity))) {
        const k = `${channel}:${t.address.toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k);
        add(channel, { targetId: t.id, address: t.address });
      }
    }
    if (rows.length) await tx.insert(notificationDeliveries).values(rows);
    await tx
      .update(alerts)
      .set(kind === "escalation" ? { lastNotifiedAt: now, escalatedAt: now } : { lastNotifiedAt: now })
      .where(eq(alerts.id, alert.id));
    return rows.length;
  }

  /** Active members whose role is listed (or listed by id) and who can see the alert's vendor. */
  async recipientUsers(tx: Transaction, tenantId: string, vendorId: string | null, roleKeys: string[], userIds: string[]): Promise<{ id: string; email: string | null; phone: string | null }[]> {
    if (!roleKeys.length && !userIds.length) return [];
    const rows = await tx
      .select({ id: users.id, email: users.email, phone: users.phone, roleKey: roles.key, scope: memberships.scopeType, membershipId: memberships.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(roles, eq(roles.id, memberships.roleId))
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.status, "active"),
          eq(users.status, "active"),
          or(roleKeys.includes(ROLE_ANY) ? sql`true` : roleKeys.length ? inArray(roles.key, roleKeys) : sql`false`, userIds.length ? inArray(users.id, userIds) : sql`false`),
        ),
      );
    const vendorScoped = rows.filter((r) => r.scope !== "tenant").map((r) => r.membershipId);
    const links = vendorScoped.length ? await tx.select().from(membershipVendors).where(inArray(membershipVendors.membershipId, vendorScoped)) : [];
    const visible = rows.filter((r) => r.scope === "tenant" || (vendorId !== null && links.some((l) => l.membershipId === r.membershipId && l.vendorId === vendorId)));
    return [...new Map(visible.map((r) => [r.id, { id: r.id, email: r.email, phone: r.phone }])).values()];
  }
}

/** Builds the effective rules from the stored rows that apply to a vendor / vehicle. */
export function resolveRuleSet(rows: RuleRow[], vendorId: string | null, vehicleId: string | null): RuleSet {
  const layer = (r: RuleRow | undefined): RuleLayer | null =>
    r
      ? {
          enabled: r.enabled,
          severity: r.severity as Severity | null,
          params: r.params as Record<string, unknown> | null,
          channels: r.channels as NotifyChannel[] | null,
          recipients: r.recipients as RuleLayer["recipients"],
          cooldownMinutes: r.cooldownMinutes,
          escalation: r.escalation as RuleLayer["escalation"],
        }
      : null;
  const overridesOf = (base: RuleRow) => {
    const vendorOverride = vendorId ? rows.find((r) => r.parentId === base.id && r.vendorId === vendorId && !r.vehicleId) : undefined;
    const vehicleOverride = vehicleId ? rows.find((r) => r.parentId === base.id && r.vehicleId === vehicleId) : undefined;
    return [layer(vendorOverride), layer(vehicleOverride)];
  };
  const builtIn = {} as Record<BuiltInAlertType, ResolvedRule>;
  for (const type of BUILT_IN_TYPES) {
    const base = rows.find((r) => !r.parentId && r.type === type);
    const d = BUILT_IN_RULES[type];
    const merged = base ? mergeRule(d, layer(base), ...overridesOf(base)) : mergeRule(d);
    builtIn[type] = { ...merged, ruleId: base?.id ?? null, name: base?.name ?? d.label };
  }
  const custom: CustomRule[] = [];
  for (const base of rows.filter((r) => !r.parentId && r.type === "custom")) {
    if (base.vendorId && base.vendorId !== vendorId) continue;
    if (base.vehicleId && base.vehicleId !== vehicleId) continue;
    const start: EffectiveRule = { enabled: true, severity: "warning", params: {}, channels: ["in_app"], recipients: { roles: ["tenant_admin", "operations_manager", "vendor_admin"], userIds: [] }, cooldownMinutes: 30, escalation: null };
    const merged = mergeRule(start, layer(base), ...overridesOf(base));
    custom.push({ ...merged, ruleId: base.id, name: base.name ?? "Custom rule", conditions: (base.conditions as Condition[] | null) ?? [], forSeconds: base.forSeconds ?? 0 });
  }
  return { builtIn, custom };
}
