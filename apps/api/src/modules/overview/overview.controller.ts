import { Controller, Get, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { activityQuery, type ActivityResponse, type OverviewResponse } from "@vms/contracts";
import { auditLogs, memberships, tenants, users, vendors } from "@vms/db";
import { and, count, eq, gte, isNull, sql } from "drizzle-orm";
import { createZodDto } from "nestjs-zod";
import type { AuthContext } from "../../common/context/request-context";
import { DatabaseService } from "../../infra/database/database.service";
import { Authenticated, CurrentAuth, RequirePermissions } from "../auth/decorators";
import { DocumentsService } from "../fleet/documents.service";
import { DriversService } from "../fleet/drivers.service";
import { VehiclesService } from "../fleet/vehicles.service";

class ActivityQueryDto extends createZodDto(activityQuery) {}

/** Audit actions grouped into the categories shown on the activity chart. */
const CATEGORY_SQL = sql<string>`case
  when ${auditLogs.action} like 'auth.%' then 'security'
  when ${auditLogs.action} like 'membership.%' or ${auditLogs.action} like 'user.%' then 'access'
  when ${auditLogs.action} like 'file.%' then 'files'
  else 'other' end`;

/** Dashboard figures for the current tenant. Every figure is computed from live data and respects RLS. */
@ApiTags("overview")
@Controller()
export class OverviewController {
  constructor(
    private readonly db: DatabaseService,
    private readonly vehiclesService: VehiclesService,
    private readonly driversService: DriversService,
    private readonly documentsService: DocumentsService,
  ) {}

  @Authenticated()
  @Get("overview")
  async overview(@CurrentAuth() auth: AuthContext): Promise<OverviewResponse> {
    const can = (p: Parameters<AuthContext["permissions"]["has"]>[0]) => auth.permissions.has(p);
    let fleet: OverviewResponse["fleet"] = null;
    if (can("vehicle.read") && can("driver.read")) {
      const [v, d] = await Promise.all([this.vehiclesService.stats(), this.driversService.stats()]);
      const c = can("document.read") ? (await this.documentsService.compliance()).vehicles : { expired: 0, expiringSoon: 0, missing: 0 };
      fleet = { vehicles: v.total, byStatus: v.byStatus, drivers: d.total, compliance: { expired: c.expired, expiringSoon: c.expiringSoon, missing: c.missing } };
    }
    return this.db.tx(async (tx) => {
      let vendorStats: OverviewResponse["vendors"] = null;
      if (can("vendor.read")) {
        const rows = await tx
          .select({ status: vendors.status, n: count() })
          .from(vendors)
          .where(isNull(vendors.deletedAt))
          .groupBy(vendors.status);
        vendorStats = {
          active: rows.find((r) => r.status === "active")?.n ?? 0,
          total: rows.reduce((s, r) => s + r.n, 0),
        };
      }

      let userStats: OverviewResponse["users"] = null;
      if (can("user.read")) {
        const rows = await tx.select({ status: memberships.status, n: count() }).from(memberships).groupBy(memberships.status);
        const of = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
        userStats = { active: of("active"), invited: of("invited"), disabled: of("disabled") };
      }

      let security: OverviewResponse["security"] = null;
      if (can("audit.read")) {
        const dayAgo = sql`now() - interval '24 hours'`;
        const weekAgo = sql`now() - interval '7 days'`;
        const [signIns] = await tx.select({ n: count() }).from(auditLogs).where(and(eq(auditLogs.action, "auth.login"), gte(auditLogs.occurredAt, dayAgo)));
        // Failed sign-ins are recorded without a tenant (the user is not signed in yet): count those of this tenant's members.
        const failed = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from audit_failed_logins_for_tenant(${auth.tenantId}::uuid, now() - interval '24 hours')`);
        const lockouts = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from audit_failed_logins_for_tenant(${auth.tenantId}::uuid, ${weekAgo}) where action = 'auth.account_locked'`);
        const [mfa] = await tx
          .select({ n: count() })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(memberships.status, "active"), eq(users.mfaEnabled, true)));
        security = {
          signInsLast24h: signIns?.n ?? 0,
          failedSignInsLast24h: Number(failed.rows[0]?.n ?? 0),
          lockoutsLast7d: Number(lockouts.rows[0]?.n ?? 0),
          usersWithMfa: mfa?.n ?? 0,
        };
      }
      return { vendors: vendorStats, users: userStats, fleet, security };
    });
  }

  /** Daily audit activity by category, in the tenant's time zone. */
  @RequirePermissions("audit.read")
  @Get("audit-logs/activity")
  activity(@Query() query: ActivityQueryDto): Promise<ActivityResponse> {
    return this.db.tx(async (tx) => {
      const tz = (await tx.select({ tz: tenants.timezone }).from(tenants).limit(1))[0]?.tz ?? "UTC";
      const rows = await tx.execute<{ day: string; category: string; n: number }>(sql`
        select to_char(date_trunc('day', ${auditLogs.occurredAt} at time zone ${tz}), 'YYYY-MM-DD') as day,
               ${CATEGORY_SQL} as category,
               count(*)::int as n
        from ${auditLogs}
        where ${auditLogs.occurredAt} >= (date_trunc('day', now() at time zone ${tz}) - make_interval(days => ${query.days - 1})) at time zone ${tz}
        group by 1, 2`);

      const today = new Date(new Date().toLocaleString("en-US", { timeZone: tz }));
      const days: ActivityResponse["days"] = [];
      for (let i = query.days - 1; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(d.getDate() - i);
        const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const of = (c: string) => Number(rows.rows.find((r) => r.day === date && r.category === c)?.n ?? 0);
        days.push({ date, security: of("security"), access: of("access"), files: of("files"), other: of("other") });
      }
      return { timezone: tz, days };
    });
  }
}
