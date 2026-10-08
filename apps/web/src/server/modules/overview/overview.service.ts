import "server-only";
import type { ActivityResponse, OverviewResponse } from "@vms/contracts";
import { todayIn } from "@vms/domain";
import type { Permission } from "@vms/permissions";
import type { AuthContext } from "@/server/core/context";
import { col, sys } from "@/server/core/mongo";
import { addDays } from "@/server/core/tenant-settings";
import { documentsService } from "@/server/modules/fleet/documents.service";
import { driversService } from "@/server/modules/fleet/drivers.service";
import { vehiclesService } from "@/server/modules/fleet/vehicles.service";

// Port of apps/api/src/modules/overview/overview.controller.ts (the queries lived in the controller).

/** Audit actions grouped into the categories shown on the activity chart (the old CATEGORY_SQL case). */
const CATEGORY_EXPR = {
  $switch: {
    branches: [
      { case: { $regexMatch: { input: "$action", regex: /^auth\./ } }, then: "security" },
      { case: { $or: [{ $regexMatch: { input: "$action", regex: /^membership\./ } }, { $regexMatch: { input: "$action", regex: /^user\./ } }] }, then: "access" },
      { case: { $regexMatch: { input: "$action", regex: /^file\./ } }, then: "files" },
    ],
    default: "other",
  },
};

/** (day::date)::timestamp AT TIME ZONE tz → the UTC instant of local midnight. */
function zonedMidnight(day: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (t: number) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
    const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
    return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - t;
  };
  let at = guess - offset(guess);
  at = guess - offset(at);
  return new Date(at);
}

/** Dashboard figures for the current tenant. Every figure is computed from live data and respects the scope. */
export class OverviewService {
  async overview(auth: AuthContext): Promise<OverviewResponse> {
    const can = (p: Permission) => auth.permissions.has(p);
    let fleet: OverviewResponse["fleet"] = null;
    if (can("vehicle.read") && can("driver.read")) {
      const [v, d] = await Promise.all([vehiclesService.stats(), driversService.stats()]);
      const c = can("document.read") ? (await documentsService.compliance()).vehicles : { expired: 0, expiringSoon: 0, missing: 0 };
      fleet = { vehicles: v.total, byStatus: v.byStatus, drivers: d.total, compliance: { expired: c.expired, expiringSoon: c.expiringSoon, missing: c.missing } };
    }

    let vendorStats: OverviewResponse["vendors"] = null;
    if (can("vendor.read")) {
      const rows = await col("vendors").aggregate<{ _id: string; n: number }>([{ $match: { deletedAt: null } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
      vendorStats = { active: rows.find((r) => r._id === "active")?.n ?? 0, total: rows.reduce((s, r) => s + r.n, 0) };
    }

    let userStats: OverviewResponse["users"] = null;
    if (can("user.read")) {
      const rows = await col("memberships").aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }]);
      const of = (s: string) => rows.find((r) => r._id === s)?.n ?? 0;
      userStats = { active: of("active"), invited: of("invited"), disabled: of("disabled") };
    }

    let security: OverviewResponse["security"] = null;
    if (can("audit.read")) {
      const now = Date.now();
      const dayAgo = new Date(now - 24 * 3_600_000);
      const weekAgo = new Date(now - 7 * 86_400_000);
      const signIns = await col("audit_logs").countDocuments({ action: "auth.login", occurredAt: { $gte: dayAgo } });
      // Failed sign-ins are recorded without a tenant (the user is not signed in yet): count those of this tenant's members.
      // Port of audit_failed_logins_for_tenant(tenant, since) (SECURITY DEFINER → sys()).
      let failed = 0;
      let lockouts = 0;
      if (auth.tenantId) {
        const members = (await sys("memberships").distinct("userId", { tenantId: auth.tenantId })).map(String);
        const base = { tenantId: null, entityType: "user", entityId: { $in: members } };
        failed = await sys("audit_logs").countDocuments({ ...base, action: { $in: ["auth.login_failed", "auth.account_locked"] }, occurredAt: { $gte: dayAgo } });
        lockouts = await sys("audit_logs").countDocuments({ ...base, action: "auth.account_locked", occurredAt: { $gte: weekAgo } });
      }
      // memberships (scoped) inner join users (global) where membership active and users.mfa_enabled
      const active = await col("memberships").find({ status: "active" }, { projection: { userId: 1 } }).toArray();
      const withMfa = new Set(
        (await sys("users").find({ _id: { $in: [...new Set(active.map((m) => String(m.userId)))] }, mfaEnabled: true }, { projection: { _id: 1 } }).toArray()).map((u) => String(u._id)),
      );
      security = {
        signInsLast24h: signIns,
        failedSignInsLast24h: failed,
        lockoutsLast7d: lockouts,
        usersWithMfa: active.filter((m) => withMfa.has(String(m.userId))).length,
      };
    }
    return { vendors: vendorStats, users: userStats, fleet, security };
  }

  /** Daily audit activity by category, in the tenant's time zone. */
  async activity(auth: AuthContext, query: { days: number }): Promise<ActivityResponse> {
    const tenant = auth.tenantId ? await sys("tenants").findOne({ _id: auth.tenantId }, { projection: { timezone: 1 } }) : null;
    const tz = (tenant?.timezone as string | undefined) ?? "UTC";
    const today = todayIn(tz);
    const since = zonedMidnight(addDays(today, -(query.days - 1)), tz);
    const rows = await col("audit_logs").aggregate<{ _id: { day: string; category: string }; n: number }>([
      { $match: { occurredAt: { $gte: since } } },
      { $group: { _id: { day: { $dateToString: { format: "%Y-%m-%d", date: "$occurredAt", timezone: tz } }, category: CATEGORY_EXPR }, n: { $sum: 1 } } },
    ]);
    const days: ActivityResponse["days"] = [];
    for (let i = query.days - 1; i >= 0; i--) {
      const date = addDays(today, -i);
      const of = (c: string) => rows.find((r) => r._id.day === date && r._id.category === c)?.n ?? 0;
      days.push({ date, security: of("security"), access: of("access"), files: of("files"), other: of("other") });
    }
    return { timezone: tz, days };
  }
}

export const overviewService = new OverviewService();
