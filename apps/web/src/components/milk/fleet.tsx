"use client";

import { Container, FileWarning, Snowflake, Truck } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { type FleetView, positions } from "@/lib/milk/engine";
import { type DocStatus, documentItems, serviceDue } from "@/lib/milk/maintenance";
import type { Vehicle, VehicleCategory } from "@/lib/milk/types";
import { Facts, MilkDetail, RowButton } from "./milk-detail";
import { CLIENT_NAME, dayTime, isoDay, LINK, nf, Pill, STATE_LABEL, STATE_TONE, TD, TDR, TH, THR } from "./milk-ui";

export const DOC_STATE: Record<DocStatus, { label: string; tone: string; rank: number }> = {
  expired: { label: "Expired", tone: "tone-critical", rank: 0 },
  due: { label: "Due soon", tone: "tone-warning", rank: 1 },
  valid: { label: "Valid", tone: "tone-good", rank: 2 },
};

const KIND: Record<VehicleCategory, string> = { ac_container: "A/C container", tanker: "Milk tanker" };

/** The fleet register: what each vehicle is, where it is now, and its papers and service. */
export function MilkFleet({ view }: { view: FleetView }) {
  const [category, setCategory] = useState<"all" | VehicleCategory>("all");
  const [client, setClient] = useState("all");
  const [gps, setGps] = useState("all");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const pos = useMemo(() => new Map(positions(view, view.nowMs).map((p) => [p.vehicleId, p])), [view]);
  const docs = useMemo(() => documentItems(view.vehicles, view.nowMs, view.settings.docWarnDays), [view]);
  const worst = (v: Vehicle) => docs.filter((d) => d.vehicleId === v.id).sort((a, b) => DOC_STATE[a.status].rank - DOC_STATE[b.status].rank)[0];
  const driver = (v: Vehicle) => view.ds.drivers.find((d) => d.id === v.driverId);
  const home = (v: Vehicle) => view.ds.geofences.find((g) => g.id === v.homeGeofenceId)?.name ?? "—";
  const providers = [...new Set(view.vehicles.map((v) => v.gpsProvider))];
  const needle = q.trim().toLowerCase();
  const list = view.vehicles.filter(
    (v) =>
      (category === "all" || v.category === category) &&
      (client === "all" || v.clientId === client) &&
      (gps === "all" || v.gpsProvider === gps) &&
      (!needle || `${v.registration} ${v.model} ${driver(v)?.name ?? ""}`.toLowerCase().includes(needle)),
  );
  const issues = view.vehicles.filter((v) => worst(v)?.status !== "valid").length;
  const v = openId ? view.vehicleById.get(openId) : undefined;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <SummaryStrip
        items={[
          { label: "Vehicles", value: view.vehicles.length, icon: Truck, tone: "brand" },
          { label: "A/C containers", value: view.vehicles.filter((x) => x.category === "ac_container").length, icon: Snowflake, tone: "info" },
          { label: "Milk tankers", value: view.vehicles.filter((x) => x.category === "tanker").length, icon: Container, tone: "info" },
          { label: "Document issues", value: issues, icon: FileWarning, tone: issues ? "warn" : "good" },
        ]}
      />
      <Panel
        title="Vehicles"
        description="A/C containers and milk tankers. Pick a vehicle number for its record."
        actions={
          <Link href="/milk/maintenance" className={LINK}>
            Open maintenance
          </Link>
        }
        bodyClassName="p-0"
      >
        <div className="grid gap-3 px-5 pb-3 sm:px-6">
          <div className="overflow-x-auto">
            <FilterChips
              label="Vehicle type"
              scrollOnPhone
              value={category}
              onChange={setCategory}
              options={[
                { value: "all", label: "All" },
                { value: "ac_container", label: "A/C containers" },
                { value: "tanker", label: "Tankers" },
              ]}
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search vehicle, model or driver" aria-label="Search vehicle, model or driver" />
            <NativeSelect value={client} onChange={(e) => setClient(e.target.value)} aria-label="Client">
              <option value="all">All clients</option>
              {Object.entries(CLIENT_NAME).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect value={gps} onChange={(e) => setGps(e.target.value)} aria-label="GPS provider">
              <option value="all">All GPS providers</option>
              {providers.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </NativeSelect>
          </div>
        </div>
        {list.length === 0 ? (
          <EmptyState icon={Truck} title="No vehicle" text="No vehicle matches these filters." />
        ) : (
          <DataTable
            head={
              <>
                <th className={TH}>Vehicle</th>
                <th className={TH}>Type</th>
                <th className={TH}>Client</th>
                <th className={TH}>Driver</th>
                <th className={TH}>Now</th>
                <th className={TH}>Documents</th>
                <th className={THR}>Odometer (km)</th>
              </>
            }
          >
            {list.map((x) => {
              const p = pos.get(x.id);
              const d = worst(x);
              return (
                <tr key={x.id}>
                  <td className={TD}>
                    <RowButton onClick={() => setOpenId(x.id)}>{x.registration}</RowButton>
                    <span className="block text-xs text-ink-3">{x.model}</span>
                  </td>
                  <td className={TD}>{KIND[x.category]}</td>
                  <td className={TD}>{CLIENT_NAME[x.clientId]}</td>
                  <td className={TD}>{driver(x)?.name ?? "—"}</td>
                  <td className={TD}>{p && <Pill tone={STATE_TONE[p.state]}>{STATE_LABEL[p.state]}</Pill>}</td>
                  <td className={TD}>{d && <Pill tone={DOC_STATE[d.status].tone}>{d.status === "valid" ? "All valid" : `${DOC_STATE[d.status].label}: ${d.kind}`}</Pill>}</td>
                  <td className={TDR}>{nf(x.odometerKm)}</td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </Panel>

      <MilkDetail open={!!v} onClose={() => setOpenId(null)} title={v?.registration} description={v && `${KIND[v.category]} · ${CLIENT_NAME[v.clientId]} · Demo data`}>
        {v && (
          <>
            <Facts
              title="Vehicle"
              rows={[
                ["Model", v.model],
                ["Body", v.bodyLabel],
                ["Home plant", home(v)],
                ["GPS provider", v.gpsProvider],
                ["Diesel tank", `${nf(v.tankLitres)} L`],
                ["Mileage target", `${v.targetKmpl} km/L`],
                ["Driver", driver(v)?.name ?? "—"],
              ]}
            />
            <Facts
              title="Now"
              rows={[
                ["State", STATE_LABEL[pos.get(v.id)!.state]],
                ["Speed", `${pos.get(v.id)!.speedKmh} km/h`],
                ["Last position", dayTime(pos.get(v.id)!.updatedAt)],
              ]}
            />
            <Facts title="Documents" rows={docs.filter((d) => d.vehicleId === v.id).map((d) => [d.kind, `${isoDay(d.expiresOn)} · ${d.status === "valid" ? "Valid" : d.status === "due" ? `${d.daysLeft} days left` : `${Math.abs(d.daysLeft)} days over`}`])} />
            <Facts
              title="Service"
              rows={[
                ["Last service", isoDay(v.lastServiceOn)],
                ["Next service at", `${nf(v.nextServiceKm)} km`],
                ["Km left", serviceDue(v).kmLeft <= 0 ? `${nf(-serviceDue(v).kmLeft)} over` : nf(serviceDue(v).kmLeft)],
              ]}
            />
            <p className="flex flex-wrap gap-4">
              <Link href="/milk/tracking" className={LINK}>
                Live tracking
              </Link>
              <Link href="/milk/trips" className={LINK}>
                Trips
              </Link>
              <Link href="/milk/maintenance" className={LINK}>
                Maintenance
              </Link>
            </p>
          </>
        )}
      </MilkDetail>
    </div>
  );
}
