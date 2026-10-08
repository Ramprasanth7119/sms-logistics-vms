import { Controller, Get, Header, Param, Query, StreamableFile } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { analyticsQuery, REPORT_KEYS, type ReportKey, reportQuery } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { AuditService } from "../audit/audit.service";
import { DatabaseService } from "../../infra/database/database.service";
import { AnalyticsService } from "./analytics.service";
import { ReportsService } from "./reports.service";

class ReportQueryDto extends createZodDto(reportQuery) {}
class AnalyticsQueryDto extends createZodDto(analyticsQuery) {}

const reportKey = (key: string): ReportKey => {
  const parsed = z.enum(REPORT_KEYS).safeParse(key);
  if (!parsed.success) throw Errors.notFound("Report");
  return parsed.data;
};

@ApiTags("reports")
@Controller()
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly analytics: AnalyticsService,
    private readonly audit: AuditService,
    private readonly db: DatabaseService,
  ) {}

  @RequirePermissions("report.read")
  @Get("reports")
  catalog(@CurrentAuth() auth: AuthContext) {
    return this.reports.catalog(auth);
  }

  @RequirePermissions("report.read")
  @Get("reports/:key")
  run(@CurrentAuth() auth: AuthContext, @Param("key") key: string, @Query() q: ReportQueryDto) {
    return this.reports.run(auth, reportKey(key), q);
  }

  /** CSV (opens in Excel). Exports are audited. */
  @RequirePermissions("report.read", "report.export")
  @Get("reports/:key/export")
  @Header("content-type", "text/csv; charset=utf-8")
  async export(@CurrentAuth() auth: AuthContext, @Param("key") key: string, @Query() q: ReportQueryDto): Promise<StreamableFile> {
    const k = reportKey(key);
    const result = await this.reports.run(auth, k, q);
    await this.db.tx((tx) => this.audit.record(tx, { action: "report.exported", entityType: "report", entityId: auth.tenantId!, after: { report: k, filters: q, rows: result.rows.length } }));
    const name = `${k}-${result.from ?? ""}${result.to ? `-${result.to}` : ""}.csv`.replace(/-+\.csv$/, ".csv");
    return new StreamableFile(Buffer.from(this.reports.toCsv(result), "utf8"), { type: "text/csv; charset=utf-8", disposition: `attachment; filename="${name}"` });
  }

  @RequirePermissions("report.read", "finance.read")
  @Get("analytics")
  dashboard(@Query() q: AnalyticsQueryDto) {
    return this.analytics.compute(q);
  }
}
