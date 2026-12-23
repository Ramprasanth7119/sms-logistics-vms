import "server-only";
import { analyticsQuery, REPORT_KEYS, type ReportKey, reportExportQuery, reportQuery } from "@vms/contracts";
import { z } from "zod";
import { auditService } from "@/server/core/audit";
import { Errors } from "@/server/core/errors";
import { col, tx } from "@/server/core/mongo";
import { route } from "@/server/core/router";
import { analyticsService } from "./analytics.service";
import { driverScoreService } from "./driver-score.service";
import { reportsService } from "./reports.service";
import { driverScoreQuery } from "@/lib/driver-score";
import { HEAVY_THROTTLE } from "@/server/core/rate-limit";

// Port of apps/api/src/modules/reports/reports.controller.ts.

const reportKey = (key: string): ReportKey => {
  const parsed = z.enum(REPORT_KEYS).safeParse(key);
  if (!parsed.success) throw Errors.notFound("Report");
  return parsed.data;
};

route({ method: "GET", path: "/reports", access: { permissions: ["report.read"] }, handler: ({ auth }) => reportsService.catalog(auth!) });

/** Petrol bunks named on fuel fills, for the daily fuel report's filter. */
route({
  method: "GET",
  path: "/fuel/stations",
  access: { permissions: ["fuel.read"] },
  handler: async () => ((await col("fuel_transactions").distinct("stationName")) as (string | null)[]).filter((x): x is string => !!x && !!x.trim()).sort(),
});

route({
  method: "GET",
  path: "/reports/:key",
  access: { permissions: ["report.read"] },
  query: reportQuery,
  handler: ({ auth, params, query }) => reportsService.run(auth!, reportKey(params.key!), query),
});

/** CSV (opens in Excel) or an Excel workbook (?format=xlsx). Exports are audited. */
route({
  method: "GET",
  path: "/reports/:key/export",
  throttle: HEAVY_THROTTLE,
  access: { permissions: ["report.read", "report.export"] },
  query: reportExportQuery,
  handler: async ({ auth, params, query }) => {
    const k = reportKey(params.key!);
    const { format, ...filters } = query;
    const result = await reportsService.run(auth!, k, filters);
    await tx(() => auditService.record({ action: "report.exported", entityType: "report", entityId: auth!.tenantId!, after: { report: k, filters, format, rows: result.rows.length } }));
    const base = `${k}-${result.from ?? ""}${result.to ? `-${result.to}` : ""}`.replace(/-+$/, "");
    if (format === "xlsx")
      return new Response(new Uint8Array(await reportsService.toXlsx(result)), {
        status: 200,
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${base}.xlsx"` },
      });
    const name = `${base}.csv`;
    return new Response(reportsService.toCsv(result), {
      status: 200,
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` },
    });
  },
});

route({ method: "GET", path: "/analytics", access: { permissions: ["report.read", "finance.read"] }, query: analyticsQuery, handler: ({ query }) => analyticsService.compute(query) });

/** Weekly and monthly driver scores (no amounts). Drivers themselves do not see the office sheet. */
route({ method: "GET", path: "/driver-scores", access: { permissions: ["driver.read", "report.read"] }, denySelf: true, query: driverScoreQuery, handler: ({ query }) => driverScoreService.sheet(query) });
