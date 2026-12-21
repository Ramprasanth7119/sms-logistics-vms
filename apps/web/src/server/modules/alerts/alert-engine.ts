import "server-only";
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
import type { Document, Filter } from "mongodb";
import { requestContext } from "../../core/context";
import { eventsService } from "../../core/events";
import { afterCommit, col, sys, tx } from "../../core/mongo";
import { afterResponse } from "../../core/after-response";
import { runJob } from "../../core/scheduler";
import type { AlertDoc, ChannelDoc, DeliveryDoc, RuleDoc, TargetDoc } from "./types";

// Port of apps/api/src/modules/alerts/alert-engine.ts. Methods drop the `tx` argument: they join
// the caller's transaction (or open their own).

type RuleRow = RuleDoc;
type AlertRow = AlertDoc;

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
  /** Page in the app the bell opens, instead of the alert. */
  link?: string;
  /** Raise at most once for this fingerprint, ever (e.g. one alert per fuel anomaly record). */
  once?: boolean;
  /** Rule already resolved by the caller (telemetry resolves all rules once per vehicle). */
  rule?: ResolvedRule;
}

const ROLE_ANY = "*";

/** "MH12AB1234" → "MH 12 AB 1234" for alert titles. */
export const displayRegistration = (r: string) => r.replace(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/, "$1 $2 $3 $4").replace(/\s+/g, " ");

export const fingerprintOf = (type: AlertType, key: string, ruleId?: string | null) => (type === "custom" ? `custom:${ruleId}:${key}` : `${type}:${key}`);

/** Starts the notification dispatcher after new deliveries commit (the interval job is the safety net). */
function kickDispatcher(): void {
  const mode = requestContext.get()?.dataMode ?? "live";
  if (mode !== "live") return;
  // after(): on Vercel the function may be frozen once the reply is sent unless the work is registered.
  afterCommit(() => afterResponse("notification dispatch", () => runJob("notification-dispatcher", mode)));
}

/**
 * Turns detections into alerts and queued notifications (specification 10): rule lookup down the
 * global → vendor → vehicle hierarchy, one open alert per fingerprint, cooldown before notifying a
 * repeat, a short reopen window instead of a new alert after resolving, quiet hours, and recipient
 * resolution (users by role and vendor scope, plus mapped Telegram / WhatsApp / email targets).
 * Runs inside the caller's transaction, in a system or tenant-scope context.
 */
export class AlertEngine {
  /** Create the organization's base rules from the built-in defaults (idempotent). */
  async ensureRules(tenantId: string): Promise<void> {
    await tx(async () => {
      const have = (await col<RuleDoc>("alert_rules")
        .find({ tenantId, parentId: null, type: { $ne: "custom" } }, { projection: { type: 1 } })
        .toArray()) as Pick<RuleDoc, "type">[];
      const missing = BUILT_IN_TYPES.filter((t) => !have.some((h) => h.type === t));
      for (const type of missing) {
        const d = BUILT_IN_RULES[type];
        const id = uuidv7();
        // INSERT … ON CONFLICT DO NOTHING (alert_rules_builtin_uq)
        await col<RuleDoc>("alert_rules").insertIgnore({
          _id: id,
          id,
          tenantId,
          type,
          name: d.label,
          enabled: d.enabled,
          severity: d.severity,
          params: d.params,
          channels: d.channels,
          recipients: d.recipients,
          cooldownMinutes: d.cooldownMinutes,
          escalation: d.escalation,
        });
      }
    });
  }

  /** Effective rules for a vehicle of a vendor (or for the vendor / organization). */
  async rulesFor(tenantId: string, vendorId: string | null, vehicleId: string | null): Promise<RuleSet> {
    const rows = await col<RuleDoc>("alert_rules")
      .find({
        tenantId,
        $and: [{ $or: [{ vendorId: null }, ...(vendorId ? [{ vendorId }] : [])] }, { $or: [{ vehicleId: null }, ...(vehicleId ? [{ vehicleId }] : [])] }],
      })
      .toArray();
    return resolveRuleSet(rows, vendorId, vehicleId);
  }

  async rule(tenantId: string, type: BuiltInAlertType, vendorId: string | null, vehicleId: string | null): Promise<ResolvedRule> {
    return (await this.rulesFor(tenantId, vendorId, vehicleId)).builtIn[type];
  }

  /**
   * Record a detection. Returns the alert (new, repeated or reopened), or null when the rule is
   * off or the detection was already handled (once).
   */
  async raise(tenantId: string, input: RaiseInput): Promise<AlertRow | null> {
    return tx(async () => {
      const rule = input.rule ?? (input.type === "custom" ? null : await this.rule(tenantId, input.type as BuiltInAlertType, input.vendorId, input.vehicleId ?? null));
      if (!rule || !rule.enabled) return null;
      const fingerprint = fingerprintOf(input.type, input.key, rule.ruleId);
      const severity = input.severity ?? rule.severity;
      const now = new Date();
      const alerts = col<AlertDoc>("alerts");

      const open = await alerts.findOne({ tenantId, fingerprint, status: { $ne: "resolved" } });
      if (open) {
        const notify = rule.cooldownMinutes > 0 && cooledDown(open.lastNotifiedAt, rule.cooldownMinutes, now);
        const updated = (await alerts.findOneAndUpdate(
          { _id: open._id },
          {
            $set: {
              lastDetectedAt: input.at,
              severity: severityRank(severity) > severityRank(open.severity as Severity) ? severity : open.severity,
              title: input.title,
              message: input.message,
              data: { ...(open.data ?? {}), ...(input.data ?? {}) },
              latitude: input.latitude ?? open.latitude,
              longitude: input.longitude ?? open.longitude,
            },
            $inc: { occurrences: 1, version: 1 },
          },
        )) as AlertRow;
        if (notify) await this.notify(updated, rule, "repeat");
        return updated;
      }
      if (input.once) {
        const seen = await alerts.findOne({ tenantId, fingerprint }, { projection: { _id: 1 } });
        if (seen) return null;
      }
      // Flapping (offline → online → offline): reopen a recently resolved alert instead of a new one.
      if (rule.cooldownMinutes > 0) {
        const [recent] = await alerts
          .find({ tenantId, fingerprint, resolvedAt: { $gt: new Date(now.getTime() - rule.cooldownMinutes * 60_000) } }, { sort: { resolvedAt: -1 }, limit: 1 })
          .toArray();
        if (recent) {
          const reopened = (await alerts.findOneAndUpdate(
            { _id: recent._id },
            {
              $set: {
                status: "open",
                lastDetectedAt: input.at,
                severity,
                title: input.title,
                message: input.message,
                data: { ...(recent.data ?? {}), ...(input.data ?? {}) },
                acknowledgedAt: null,
                acknowledgedBy: null,
                resolvedAt: null,
                resolvedBy: null,
                resolution: null,
              },
              $inc: { occurrences: 1, version: 1 },
            },
          )) as AlertRow;
          if (cooledDown(recent.lastNotifiedAt, rule.cooldownMinutes, now)) await this.notify(reopened, rule, "repeat");
          return reopened;
        }
      }

      const id = uuidv7();
      const created: AlertRow = {
        _id: id,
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
        status: "open",
        occurrences: 1,
        firstDetectedAt: input.at,
        lastDetectedAt: input.at,
        lastNotifiedAt: null,
        escalatedAt: null,
        acknowledgedBy: null,
        acknowledgedAt: null,
        resolvedBy: null,
        resolvedAt: null,
        resolution: null,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        data: input.data ?? {},
        createdAt: now,
        updatedAt: now,
        version: 1,
      };
      // ON CONFLICT DO NOTHING (alerts_open_fingerprint_uq): a concurrent detection created it.
      if (!(await alerts.insertIgnore(created))) return null;
      await this.notify(created, rule, "alert", undefined, input.link);
      await eventsService.emit({
        type: "alert.created",
        aggregateType: "alert",
        aggregateId: id,
        vendorId: input.vendorId,
        payload: { alertId: id, type: input.type, severity, vehicleId: input.vehicleId ?? null, title: input.title },
      });
      return created;
    });
  }

  /** Close open alerts of a fingerprint because the condition cleared (e.g. "back online"). */
  async autoResolve(tenantId: string, type: AlertType, key: string, reason: string, ruleId?: string | null): Promise<number> {
    const fingerprint = fingerprintOf(type, key, ruleId);
    return tx(async () => {
      const alerts = col<AlertDoc>("alerts");
      const rows = (await alerts.find({ tenantId, fingerprint, status: { $ne: "resolved" } }, { projection: { _id: 1, vendorId: 1 } }).toArray()) as Pick<AlertDoc, "_id" | "vendorId">[];
      if (!rows.length) return 0;
      await alerts.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { status: "resolved", resolvedAt: new Date(), resolution: reason }, $inc: { version: 1 } });
      for (const r of rows) {
        await eventsService.emit({ type: "alert.resolved", aggregateType: "alert", aggregateId: r._id, vendorId: r.vendorId, payload: { alertId: r._id, automatic: true, reason } });
      }
      return rows.length;
    });
  }

  /**
   * Queue the messages for an alert: in-app to each recipient user, email to users and mapped
   * mailboxes, Telegram and WhatsApp to mapped chats / numbers. A channel that is not set up is
   * recorded as skipped so the gap is visible in the delivery log.
   */
  async notify(alert: AlertRow, rule: ResolvedRule, kind: "alert" | "repeat" | "escalation", roleOverride?: string[], link?: string): Promise<number> {
    return tx(async () => {
      const severity = alert.severity as Severity;
      const recipients = await this.recipientUsers(alert.tenantId, alert.vendorId, roleOverride ?? rule.recipients.roles, roleOverride ? [] : rule.recipients.userIds);
      const channelRows = await col<ChannelDoc>("notification_channels").find({ tenantId: alert.tenantId }).toArray();
      const ready = (c: NotifyChannel): string | null => {
        if (c === "in_app") return null;
        const row = channelRows.find((r) => r.channel === c);
        if (c === "email") return row && !row.enabled ? "Email notifications are switched off" : null;
        if (!row || !row.enabled) return `${c === "telegram" ? "Telegram" : "WhatsApp"} is not set up`;
        if (!row.secret && (c === "telegram" || (row.config as { provider?: string }).provider !== "mock")) return `${c === "telegram" ? "Telegram bot token" : "WhatsApp access token"} missing`;
        return null;
      };
      const scopes: Filter<TargetDoc>[] = [{ vendorId: null, vehicleId: null }];
      if (alert.vendorId) scopes.push({ vendorId: alert.vendorId, vehicleId: null });
      if (alert.vehicleId) scopes.push({ vehicleId: alert.vehicleId });
      const targets = await col<TargetDoc>("notification_targets").find({ tenantId: alert.tenantId, enabled: true, $or: scopes }).toArray();
      const tenant = await sys("tenants").findOne({ _id: alert.tenantId }, { projection: { timezone: 1, settings: 1 } });
      const quiet = ((tenant?.settings as { notifications?: { quietHours?: QuietHours | null } } | null)?.notifications?.quietHours ?? null) as QuietHours | null;
      const now = new Date();
      const holdUntil = quietHoursEnd(quiet, severity, now, (tenant?.timezone as string | undefined) ?? "Asia/Kolkata");
      const prefix = kind === "escalation" ? "Escalated: " : kind === "repeat" ? "Still active: " : "";
      const rows: DeliveryDoc[] = [];
      const add = (channel: NotifyChannel, to: { userId?: string; targetId?: string; address?: string | null }) => {
        const skipped = ready(channel);
        const id = uuidv7();
        rows.push({
          _id: id,
          id,
          tenantId: alert.tenantId,
          alertId: alert._id,
          link: channel === "in_app" ? (link ?? null) : null,
          kind,
          channel,
          userId: to.userId ?? null,
          targetId: to.targetId ?? null,
          address: to.address ?? null,
          title: `${prefix}${alert.title}`,
          body: alert.message,
          severity,
          status: skipped ? "skipped" : "queued",
          attempts: 0,
          error: skipped,
          nextAttemptAt: channel !== "in_app" && holdUntil ? holdUntil : now,
          provider: null,
          providerMessageId: null,
          sentAt: null,
          deliveredAt: null,
          readAt: null,
          createdAt: now,
          updatedAt: now,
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
          add(channel, { targetId: t._id, address: t.address });
        }
      }
      if (rows.length) {
        await col<DeliveryDoc>("notification_deliveries").insertMany(rows);
        if (rows.some((r) => r.status === "queued")) kickDispatcher();
      }
      await col<AlertDoc>("alerts").updateOne({ _id: alert._id }, { $set: kind === "escalation" ? { lastNotifiedAt: now, escalatedAt: now } : { lastNotifiedAt: now } });
      return rows.length;
    });
  }

  /** Active members whose role is listed (or listed by id) and who can see the alert's vendor. */
  async recipientUsers(tenantId: string, vendorId: string | null, roleKeys: string[], userIds: string[]): Promise<{ id: string; email: string | null; phone: string | null }[]> {
    if (!roleKeys.length && !userIds.length) return [];
    // memberships ⋈ users ⋈ roles (identity tables are reached unscoped, filtered by tenant like the old query).
    const members = await sys("memberships").find({ tenantId, status: "active" }, { projection: { _id: 1, userId: 1, roleId: 1, scopeType: 1 } }).toArray();
    if (!members.length) return [];
    const roleRows = await sys("roles").find({ _id: { $in: [...new Set(members.map((m) => String(m.roleId)))] } }, { projection: { _id: 1, key: 1 } }).toArray();
    const userRows = await sys("users")
      .find({ _id: { $in: [...new Set(members.map((m) => String(m.userId)))] }, status: "active" }, { projection: { _id: 1, email: 1, phone: 1 } })
      .toArray();
    const roleKey = new Map(roleRows.map((r) => [String(r._id), String(r.key)]));
    const userById = new Map(userRows.map((u) => [String(u._id), u]));
    const rows = members
      .filter((m) => userById.has(String(m.userId)) && roleKey.has(String(m.roleId)))
      .filter((m) => roleKeys.includes(ROLE_ANY) || roleKeys.includes(roleKey.get(String(m.roleId))!) || userIds.includes(String(m.userId)))
      .map((m) => {
        const u = userById.get(String(m.userId))!;
        return { id: String(u._id), email: (u.email as string | null) ?? null, phone: (u.phone as string | null) ?? null, scope: m.scopeType as string, membershipId: String(m._id) };
      });
    const vendorScoped = rows.filter((r) => r.scope !== "tenant").map((r) => r.membershipId);
    const links = vendorScoped.length ? await sys("membership_vendors").find({ membershipId: { $in: vendorScoped } }).toArray() : [];
    const visible = rows.filter((r) => r.scope === "tenant" || (vendorId !== null && links.some((l) => l.membershipId === r.membershipId && l.vendorId === vendorId)));
    return [...new Map(visible.map((r) => [r.id, { id: r.id, email: r.email, phone: r.phone }])).values()];
  }
}

export const alertEngine = new AlertEngine();

/** Builds the effective rules from the stored rows that apply to a vendor / vehicle. */
export function resolveRuleSet(rows: (RuleRow | Document)[], vendorId: string | null, vehicleId: string | null): RuleSet {
  const list = rows as RuleRow[];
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
    const vendorOverride = vendorId ? list.find((r) => r.parentId === base._id && r.vendorId === vendorId && !r.vehicleId) : undefined;
    const vehicleOverride = vehicleId ? list.find((r) => r.parentId === base._id && r.vehicleId === vehicleId) : undefined;
    return [layer(vendorOverride), layer(vehicleOverride)];
  };
  const builtIn = {} as Record<BuiltInAlertType, ResolvedRule>;
  for (const type of BUILT_IN_TYPES) {
    const base = list.find((r) => !r.parentId && r.type === type);
    const d = BUILT_IN_RULES[type];
    const merged = base ? mergeRule(d, layer(base), ...overridesOf(base)) : mergeRule(d);
    builtIn[type] = { ...merged, ruleId: base?._id ?? null, name: base?.name ?? d.label };
  }
  const custom: CustomRule[] = [];
  for (const base of list.filter((r) => !r.parentId && r.type === "custom")) {
    if (base.vendorId && base.vendorId !== vendorId) continue;
    if (base.vehicleId && base.vehicleId !== vehicleId) continue;
    const start: EffectiveRule = { enabled: true, severity: "warning", params: {}, channels: ["in_app"], recipients: { roles: ["tenant_admin", "operations_manager", "vendor_admin"], userIds: [] }, cooldownMinutes: 30, escalation: null };
    const merged = mergeRule(start, layer(base), ...overridesOf(base));
    custom.push({ ...merged, ruleId: base._id, name: base.name ?? "Custom rule", conditions: (base.conditions as Condition[] | null) ?? [], forSeconds: base.forSeconds ?? 0 });
  }
  return { builtIn, custom };
}
