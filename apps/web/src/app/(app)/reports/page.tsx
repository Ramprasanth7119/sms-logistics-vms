"use client";

import "../../design-system/ds.css";
import "@/components/analytics/analytics.css";
import { useQuery } from "@tanstack/react-query";
import type { ReportKey } from "@vms/contracts";
import { FileBarChart } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { NativeSelect } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { SheetExportsMenu } from "@/components/operations/sheet-exports";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/common/query-error";
import { Catalog, Filters, ReportRunner } from "@/components/reports/report-runner";
import { useCan } from "@/lib/auth/session";

function ReportsScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const tenant = useTenantKey();
  const can = useCan();
  const catalog = useQuery({ queryKey: [tenant, "reports", "catalog"], queryFn: () => api<Catalog[]>("/reports"), staleTime: 10 * 60_000 });
  const key = (params.get("report") as ReportKey | null) ?? catalog.data?.[0]?.key ?? null;
  const report = catalog.data?.find((r) => r.key === key) ?? null;
  const filters: Filters = Object.fromEntries(["from", "to", "vendorId", "vehicleId", "driverId", "customerId", "status", "category", "station"].map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v));
  const go = (k: string, f: Filters) => {
    const sp = new URLSearchParams({ report: k, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Record<string, string> });
    router.replace(`/reports?${sp.toString()}`);
  };
  const groups = [...new Set((catalog.data ?? []).map((r) => r.group))];
  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Reports"
          description="Standard reports for the fleet, trips, fuel, finance, tracking and compliance. Print, save as PDF or export to Excel."
          actions={
            <div className="flex flex-wrap gap-2">
              <SheetExportsMenu />
              {can("finance.read") && (
                <Button variant="outline" nativeButton={false} render={<Link href="/analytics" />}>
                  Analytics dashboard
                </Button>
              )}
            </div>
          }
        />
      </div>
      {catalog.isError && !catalog.data ? (
        <QueryError query={catalog} what="Reports" card={false} />
      ) : catalog.isLoading ? (
        <Skeleton className="h-96 rounded-[32px]" />
      ) : !catalog.data?.length ? (
        <EmptyState icon={FileBarChart} title="No reports" text="You do not have access to reports." />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Reports" className="print:hidden">
            <NativeSelect aria-label="Report" className="lg:hidden" value={key ?? ""} onChange={(e) => go(e.target.value, filters)}>
              {catalog.data.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.group} · {r.title}
                </option>
              ))}
            </NativeSelect>
            <div className="vms-card hidden p-3 lg:block" data-testid="report-catalog">
              {groups.map((g) => (
                <div key={g} className="mb-2">
                  <p className="px-3 pt-2 pb-1 text-xs font-medium text-ink-3">{g}</p>
                  {catalog.data!
                    .filter((r) => r.group === g)
                    .map((r) => (
                      <button
                        key={r.key}
                        type="button"
                        aria-current={r.key === key ? "page" : undefined}
                        onClick={() => go(r.key, { from: filters.from, to: filters.to, vendorId: filters.vendorId })}
                        className={cn("block w-full rounded-xl px-3 py-2 text-left text-sm text-ink-2 transition-colors hover:bg-surface-sunken hover:text-foreground", r.key === key && "bg-primary font-semibold text-primary-foreground hover:bg-primary hover:text-primary-foreground")}
                      >
                        {r.title}
                      </button>
                    ))}
                </div>
              ))}
            </div>
          </nav>
          {report && <ReportRunner key={report.key} report={report} filters={filters} setFilters={(f) => go(report.key, f)} />}
        </div>
      )}
    </>
  );
}

export default function ReportsPage() {
  return (
    <Suspense>
      <ReportsScreen />
    </Suspense>
  );
}
