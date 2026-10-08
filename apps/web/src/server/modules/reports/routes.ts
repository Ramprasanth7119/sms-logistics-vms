import "server-only";
import { analyticsQuery, REPORT_KEYS, type ReportKey, reportQuery } from "@vms/contracts";
import { z } from "zod";
import { auditService } from "@/server/core/audit";
import { Errors } from "@/server/core/errors";
import { tx } from "@/server/core/mongo";
import { route } from "@/server/core/router";
import { analyticsService } from "./analytics.service";
import { reportsService } from "./reports.service";

// Port of apps/api/src/modules/reports/reports.controller.ts.

const reportKey = (key: string): ReportKey => {
  const parsed = z.enum(REPORT_KEYS).safeParse(key);
  if (!parsed.success) throw Errors.notFound("Report");
  return parsed.data;
};

route({ method: "GET", path: "/reports", access: { permissions: ["report.read"] }, handler: ({ auth }) => reportsService.catalog(auth!) });

route({
  method: "GET",
  path: "/reports/:key",
  access: { permissions: ["report.read"] },
  query: reportQuery,
  handler: ({ auth, params, query }) => reportsService.run(auth!, reportKey(params.key!), query),
});

/** CSV (opens in Excel). Exports are audited. */
route({
  method: "GET",
  path: "/reports/:key/export",
  access: { permissions: ["report.read", "report.export"] },
  query: reportQuery,
  handler: async ({ auth, params, query }) => {
    const k = reportKey(params.key!);
    const result = await reportsService.run(auth!, k, query);
    await tx(() => auditService.record({ action: "report.exported", entityType: "report", entityId: auth!.tenantId!, after: { report: k, filters: query, rows: result.rows.length } }));
    const name = `${k}-${result.from ?? ""}${result.to ? `-${result.to}` : ""}.csv`.replace(/-+\.csv$/, ".csv");
    return new Response(reportsService.toCsv(result), {
      status: 200,
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` },
    });
  },
});

route({ method: "GET", path: "/analytics", access: { permissions: ["report.read", "finance.read"] }, query: analyticsQuery, handler: ({ query }) => analyticsService.compute(query) });
