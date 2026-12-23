"use client";

import { BellRing, CheckCheck, CircleAlert, Info, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, Panel } from "@/components/common/page";
import { NativeSelect, TextInput } from "@/components/common/field";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { useAckedAlerts } from "@/lib/milk/decisions";
import { breachKey } from "@/lib/milk/response";
import { BreachResponse } from "./breach-response";
import type { FleetView } from "@/lib/milk/engine";
import type { Alert, AlertType, Severity } from "@/lib/milk/types";
import { More } from "./milk-detail";
import { CLIENT_NAME, dayTime, LINK, SeverityPill } from "./milk-ui";

const TYPE: Record<AlertType, string> = {
  temperature: "Temperature",
  delay: "Delay",
  stoppage: "Stoppage",
  deviation: "Deviation",
  low_mileage: "Mileage",
  fuel_anomaly: "Diesel entry",
  document: "Documents",
  maintenance: "Maintenance",
  gps_offline: "GPS",
};

/** Where the record behind an alert is shown. */
export const ALERT_PAGE: Record<AlertType, string> = {
  temperature: "/milk/cold-chain",
  delay: "/milk/trips",
  stoppage: "/milk/trips",
  deviation: "/milk/trips",
  low_mileage: "/milk/fuel",
  fuel_anomaly: "/milk/fuel",
  document: "/milk/maintenance",
  maintenance: "/milk/maintenance",
  gps_offline: "/milk/tracking",
};

type Status = "open" | "acked" | "all";
const PAGE = 25;

/** Every alert the rules raised, with filters; acknowledging only marks it in this browser. */
export function MilkAlerts({ view }: { view: FleetView }) {
  const [acked, setAcked] = useAckedAlerts();
  const [status, setStatus] = useState<Status>("open");
  const [severity, setSeverity] = useState<Severity | "all">("all");
  const [type, setType] = useState<AlertType | "all">("all");
  const [client, setClient] = useState("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);

  const open = view.alerts.filter((a) => !acked[a.id]);
  const needle = q.trim().toLowerCase();
  const matches = (a: Alert) => {
    const v = view.vehicleById.get(a.vehicleId);
    return (
      (status === "all" || (status === "open") === !acked[a.id]) &&
      (severity === "all" || a.severity === severity) &&
      (type === "all" || a.type === type) &&
      (client === "all" || v?.clientId === client) &&
      (!needle || `${a.title} ${a.detail} ${v?.registration ?? ""}`.toLowerCase().includes(needle))
    );
  };
  const list = view.alerts.filter(matches);
  const openShown = list.filter((a) => !acked[a.id]);
  const count = (s: Severity) => open.filter((a) => a.severity === s).length;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <SummaryStrip
        items={[
          { label: "Critical open", value: count("critical"), icon: CircleAlert, tone: count("critical") ? "bad" : "good", active: severity === "critical", onClick: () => setSeverity(severity === "critical" ? "all" : "critical") },
          { label: "Warnings open", value: count("warning"), icon: TriangleAlert, tone: count("warning") ? "warn" : "good", active: severity === "warning", onClick: () => setSeverity(severity === "warning" ? "all" : "warning") },
          { label: "For information", value: count("info"), icon: Info, tone: "info", active: severity === "info", onClick: () => setSeverity(severity === "info" ? "all" : "info") },
        ]}
      />
      <Panel
        title="Alerts"
        description="Raised by fixed rules (temperature, delay, stoppage, diesel, document dates), not by AI."
        actions={
          <Button size="xs" variant="outline" disabled={openShown.length === 0} onClick={() => openShown.forEach((a) => setAcked(a.id, new Date().toISOString()))}>
            <CheckCheck aria-hidden /> Acknowledge all shown ({openShown.length})
          </Button>
        }
        bodyClassName="p-0"
      >
        <div className="grid gap-3 px-5 pb-3 sm:px-6">
          <div className="overflow-x-auto">
            <FilterChips
              label="Status"
              scrollOnPhone
              value={status}
              onChange={setStatus}
              options={[
                { value: "open", label: "Open", count: open.length },
                { value: "acked", label: "Acknowledged", count: view.alerts.length - open.length },
                { value: "all", label: "All", count: view.alerts.length },
              ]}
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search alerts or vehicle" aria-label="Search alerts or vehicle" />
            <NativeSelect value={type} onChange={(e) => setType(e.target.value as AlertType | "all")} aria-label="Alert type">
              <option value="all">All types</option>
              {(Object.keys(TYPE) as AlertType[]).map((t) => (
                <option key={t} value={t}>
                  {TYPE[t]}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect value={client} onChange={(e) => setClient(e.target.value)} aria-label="Client">
              <option value="all">All clients</option>
              {Object.entries(CLIENT_NAME).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        {list.length === 0 ? (
          <EmptyState icon={BellRing} title="No alerts here" text="Change the filters to see other alerts." />
        ) : (
          <ul className="divide-y divide-border border-t border-border">
            {list.slice(0, shown).map((a) => (
              <li key={a.id} className="flex flex-wrap items-start gap-3 px-5 py-3.5 sm:px-6">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-3">
                    <SeverityPill severity={a.severity} /> {TYPE[a.type]} · {dayTime(a.at)}
                  </p>
                  <p className="mt-1.5 text-sm font-semibold">
                    {view.vehicleById.get(a.vehicleId)?.registration}: {a.title}
                  </p>
                  <p className="text-[0.8125rem] text-ink-2">{a.detail}</p>
                </div>
                <div className="flex items-center gap-3">
                  <Link href={ALERT_PAGE[a.type]} className={LINK}>
                    Open
                  </Link>
                  {(a.type === "temperature" || a.type === "deviation") && (
                    <BreachResponse
                      breachKey={breachKey(a.type === "temperature" ? "temperature" : "route", a.vehicleId, a.at)}
                      title={`${view.vehicleById.get(a.vehicleId)?.registration ?? ""}: ${a.title}`}
                      facts={[
                        ["Type", TYPE[a.type]],
                        ["When", dayTime(a.at)],
                        ["Detail", a.detail],
                      ]}
                    />
                  )}
                  <Button size="xs" variant={acked[a.id] ? "ghost" : "outline"} onClick={() => setAcked(a.id, acked[a.id] ? null : new Date().toISOString())}>
                    {acked[a.id] ? "Reopen" : "Acknowledge"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <More shown={shown} total={list.length} onMore={() => setShown(shown + PAGE)} />
      </Panel>
    </div>
  );
}
