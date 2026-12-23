"use client";

import { FileSpreadsheet, FileText } from "lucide-react";
import { useMemo, useState } from "react";
import { NativeSelect } from "@/components/common/field";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import type { FleetView } from "@/lib/milk/engine";
import { buildReports, type Cell, type ReportPeriod, reportWindow } from "@/lib/milk/reports";
import { DEFAULT_RATES } from "@/lib/milk/settings";
import type { ClientId, VehicleCategory } from "@/lib/milk/types";
import { downloadXlsx } from "@/lib/milk/xlsx";
import { More } from "./milk-detail";
import { CLIENT_NAME, isoDay, TH } from "./milk-ui";

const show = (c: Cell) => (typeof c === "number" ? c.toLocaleString("en-IN") : /^\d{4}-\d\d-\d\d$/.test(c) ? isoDay(c) : c);
const PAGE = 25;

/** Ready-made reports for yesterday, a week or a month, downloaded as Excel. The profit table is for the admin only. */
export function MilkReports({ view, money }: { view: FleetView; money: boolean }) {
  const [period, setPeriod] = useState<ReportPeriod>("week");
  const [category, setCategory] = useState<"all" | VehicleCategory>("all");
  const [clientId, setClientId] = useState<"all" | ClientId>("all");
  const [id, setId] = useState("summary");
  const [shown, setShown] = useState(PAGE);

  const tables = useMemo(() => buildReports(view, { period, category, clientId }, money ? DEFAULT_RATES : undefined), [view, period, category, clientId, money]);
  const t = tables.find((x) => x.id === id) ?? tables[0]!;
  const w = reportWindow(view, period);
  const day = (ms: number) => isoDay(new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10));

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="grid gap-3">
        <div className="overflow-x-auto">
          <FilterChips
            label="Days"
            scrollOnPhone
            value={period}
            onChange={setPeriod}
            options={[
              { value: "day", label: "Yesterday" },
              { value: "week", label: "Last 7 days" },
              { value: "month", label: "Last 30 days" },
            ]}
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <NativeSelect value={id} onChange={(e) => { setId(e.target.value); setShown(PAGE); }} aria-label="Report">
            {tables.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect value={category} onChange={(e) => setCategory(e.target.value as "all" | VehicleCategory)} aria-label="Vehicle type">
            <option value="all">All vehicles</option>
            <option value="ac_container">A/C containers</option>
            <option value="tanker">Milk tankers</option>
          </NativeSelect>
          <NativeSelect value={clientId} onChange={(e) => setClientId(e.target.value as "all" | ClientId)} aria-label="Client">
            <option value="all">All clients</option>
            {Object.entries(CLIENT_NAME).map(([cid, name]) => (
              <option key={cid} value={cid}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>

      <Panel
        title={t.title}
        description={`${t.description}. ${period === "day" ? day(w.fromMs) : `${day(w.fromMs)} to ${day(w.toMs)}`}. Demo data.`}
        actions={
          <Button size="sm" variant="outline" disabled={!t.rows.length} onClick={() => void downloadXlsx(`milk-demo-${t.id}-${period}`, [t.headers, ...t.rows], t.title)}>
            <FileSpreadsheet aria-hidden /> Download Excel
          </Button>
        }
        bodyClassName="p-0"
      >
        {t.rows.length === 0 ? (
          <EmptyState icon={FileText} title="Nothing to report" text="No record for these filters." />
        ) : (
          <DataTable
            head={t.headers.map((h) => (
              <th key={h} className={TH}>
                {h}
              </th>
            ))}
          >
            {t.rows.slice(0, shown).map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={t.headers[j]} className="num max-w-72 min-w-24 px-4 py-2.5">
                    {show(c)}
                  </td>
                ))}
              </tr>
            ))}
          </DataTable>
        )}
        <More shown={shown} total={t.rows.length} onMore={() => setShown(shown + PAGE)} />
        {t.note && <p className="px-5 py-3 text-xs text-ink-3 sm:px-6">{t.note}</p>}
      </Panel>
    </div>
  );
}
