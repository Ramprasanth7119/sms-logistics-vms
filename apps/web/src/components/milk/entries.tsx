"use client";

import { ClipboardList, Fuel, Gauge, Thermometer, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { DataTable, EmptyState, Panel } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/session";
import { useMilkEntries } from "@/lib/milk/decisions";
import type { FleetView } from "@/lib/milk/engine";
import { checkDiesel, checkOdometer, checkReefer, ENTRY_LABEL, entrySummary, sortEntries, type EntryErrors, type EntryKind, type MilkEntry, type NewEntry } from "@/lib/milk/entries";
import { dayMonth, dayTime, regOf, TD, TH } from "./milk-ui";

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Local date-time for an <input type="datetime-local">, in India time. */
const localInput = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 16);
/** Back from the input (India time) to a timestamp. */
const fromLocalInput = (v: string) => (v ? new Date(`${v}:00+05:30`).toISOString() : "");

function VehicleSelect({ view, value, onChange, error, filter }: { view: FleetView; value: string; onChange: (v: string) => void; error?: string; filter?: (id: string) => boolean }) {
  const list = view.vehicles.filter((v) => !filter || filter(v.id));
  return (
    <Field label="Vehicle" error={error}>
      {(id, describedBy) => (
        <NativeSelect id={id} aria-describedby={describedBy} aria-invalid={!!error} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a vehicle</option>
          {list.map((v) => (
            <option key={v.id} value={v.id}>
              {v.registration} · {v.bodyLabel}
            </option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );
}

function NumberField({ label, value, onChange, error, hint, suffix }: { label: string; value: string; onChange: (v: string) => void; error?: string; hint?: string; suffix?: string }) {
  return (
    <Field label={suffix ? `${label} (${suffix})` : label} error={error} hint={hint}>
      {(id, describedBy) => <TextInput id={id} inputMode="decimal" aria-describedby={describedBy} aria-invalid={!!error} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

function Form({ title, description, icon: Icon, onSubmit, children }: { title: string; description: string; icon: typeof Fuel; onSubmit: () => void; children: React.ReactNode }) {
  return (
    <Panel
      title={
        <span className="inline-flex items-center gap-2">
          <Icon className="size-4 text-ink-3" aria-hidden /> {title}
        </span>
      }
      description={description}
    >
      <form
        noValidate
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {children}
        <div className="flex justify-end">
          <Button type="submit" size="sm">
            Save entry
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function DieselForm({ view, save }: { view: FleetView; save: (e: NewEntry) => void }) {
  const [f, setF] = useState({ vehicleId: "", litres: "", price: "", odometer: "", station: "" });
  const [errors, setErrors] = useState<EntryErrors>({});
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const tank = view.vehicleById.get(f.vehicleId)?.tankLitres;
  return (
    <Form
      title="Diesel"
      description="A diesel bill: litres, price and the odometer when filled."
      icon={Fuel}
      onSubmit={() => {
        const r = checkDiesel(f, tank);
        setErrors(r.errors);
        if (!r.value) return;
        save({ kind: "diesel", vehicleId: f.vehicleId, ...r.value });
        setF({ vehicleId: f.vehicleId, litres: "", price: f.price, odometer: "", station: f.station });
      }}
    >
      <VehicleSelect view={view} value={f.vehicleId} onChange={set("vehicleId")} error={errors.vehicleId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label="Litres" value={f.litres} onChange={set("litres")} error={errors.litres} hint={tank ? `Tank holds ${tank} L` : undefined} />
        <NumberField label="Price per litre" suffix="₹" value={f.price} onChange={set("price")} error={errors.price} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label="Odometer" suffix="km" value={f.odometer} onChange={set("odometer")} error={errors.odometer} />
        <Field label="Petrol bunk" error={errors.station}>
          {(id, describedBy) => <TextInput id={id} aria-describedby={describedBy} aria-invalid={!!errors.station} value={f.station} onChange={(e) => set("station")(e.target.value)} />}
        </Field>
      </div>
    </Form>
  );
}

function ReeferForm({ view, save }: { view: FleetView; save: (e: NewEntry) => void }) {
  const [f, setF] = useState({ vehicleId: "", readAt: localInput(view.nowMs), tempC: "", loaded: "yes" });
  const [errors, setErrors] = useState<EntryErrors>({});
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Form
      title="Reefer reading"
      description="A container temperature read by hand, when the sensor is down or for a check."
      icon={Thermometer}
      onSubmit={() => {
        const r = checkReefer({ vehicleId: f.vehicleId, readAt: fromLocalInput(f.readAt), tempC: f.tempC }, Date.now());
        setErrors(r.errors);
        if (!r.value) return;
        save({ kind: "reefer", vehicleId: f.vehicleId, loaded: f.loaded === "yes", ...r.value });
        setF((x) => ({ ...x, tempC: "" }));
      }}
    >
      <VehicleSelect view={view} value={f.vehicleId} onChange={set("vehicleId")} error={errors.vehicleId} filter={(id) => view.vehicleById.get(id)?.category === "ac_container"} />
      <div className="grid gap-3 sm:grid-cols-3">
        <NumberField label="Temperature" suffix="°C" value={f.tempC} onChange={set("tempC")} error={errors.tempC} />
        <Field label="Read at" error={errors.readAt}>
          {(id, describedBy) => <TextInput id={id} type="datetime-local" aria-describedby={describedBy} aria-invalid={!!errors.readAt} value={f.readAt} onChange={(e) => set("readAt")(e.target.value)} />}
        </Field>
        <Field label="Load">
          {(id) => (
            <NativeSelect id={id} value={f.loaded} onChange={(e) => set("loaded")(e.target.value)}>
              <option value="yes">Loaded</option>
              <option value="no">Empty</option>
            </NativeSelect>
          )}
        </Field>
      </div>
    </Form>
  );
}

function OdometerForm({ view, save }: { view: FleetView; save: (e: NewEntry) => void }) {
  const [f, setF] = useState({ vehicleId: "", tripId: "", open: "", close: "" });
  const [errors, setErrors] = useState<EntryErrors>({});
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v, ...(k === "vehicleId" ? { tripId: "" } : {}) }));
  const routeName = useMemo(() => new Map(view.ds.routes.map((r) => [r.id, r.name])), [view]);
  // The vehicle's trips that started in the last three days, newest first.
  const trips = useMemo(
    () =>
      view.trips
        .filter((t) => t.vehicleId === f.vehicleId && Date.parse(t.plannedDeparture) >= view.nowMs - 3 * 86_400_000 && Date.parse(t.plannedDeparture) <= view.nowMs)
        .sort((a, b) => b.plannedDeparture.localeCompare(a.plannedDeparture)),
    [view, f.vehicleId],
  );
  return (
    <Form
      title="Trip odometer"
      description="Opening and closing km of a trip, to check against the GPS distance."
      icon={Gauge}
      onSubmit={() => {
        const r = checkOdometer(f);
        const errs = { ...r.errors, ...(f.vehicleId ? {} : { vehicleId: "Choose the vehicle." }) };
        setErrors(errs);
        if (!r.value || !f.vehicleId) return;
        save({ kind: "odometer", vehicleId: f.vehicleId, tripId: f.tripId, ...r.value });
        setF({ vehicleId: f.vehicleId, tripId: "", open: "", close: "" });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <VehicleSelect view={view} value={f.vehicleId} onChange={set("vehicleId")} error={errors.vehicleId} />
        <Field label="Trip" error={errors.tripId} hint={f.vehicleId && trips.length === 0 ? "No trip in the last three days." : undefined}>
          {(id, describedBy) => (
            <NativeSelect id={id} aria-describedby={describedBy} aria-invalid={!!errors.tripId} value={f.tripId} onChange={(e) => set("tripId")(e.target.value)} disabled={!f.vehicleId}>
              <option value="">{f.vehicleId ? "Choose a trip" : "Choose the vehicle first"}</option>
              {trips.map((t) => (
                <option key={t.id} value={t.id}>
                  {dayMonth(t.plannedDeparture)} · {routeName.get(t.routeId) ?? t.routeId}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label="Opening" suffix="km" value={f.open} onChange={set("open")} error={errors.open} />
        <NumberField label="Closing" suffix="km" value={f.close} onChange={set("close")} error={errors.close} />
      </div>
    </Form>
  );
}

/**
 * Add entries: diesel, reefer readings and trip odometers typed by hand. Each form checks for typing
 * slips first. Demo only: entries stay in this browser and do not change the sample figures.
 */
export function MilkEntries({ view }: { view: FleetView }) {
  const me = useSession((s) => s.me);
  const [stored, setStored] = useMilkEntries();
  const [kind, setKind] = useState<EntryKind | "all">("all");
  const entries = useMemo(() => sortEntries(Object.values(stored)), [stored]);
  const shown = entries.filter((e) => kind === "all" || e.kind === kind);
  const save = (e: NewEntry) => {
    const entry: MilkEntry = { ...e, id: newId(), at: new Date().toISOString(), by: me?.user.name ?? "This browser" };
    setStored(entry.id, entry);
    toast.success(`${ENTRY_LABEL[entry.kind]} saved in this browser`);
  };
  const count = (k: EntryKind) => entries.filter((e) => e.kind === k).length;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="grid gap-4 xl:grid-cols-3">
        <DieselForm view={view} save={save} />
        <ReeferForm view={view} save={save} />
        <OdometerForm view={view} save={save} />
      </div>
      <Panel
        title="Entries typed in this browser"
        description="Not sent to the server and not added to the sample figures on the other pages. Saving them for real is a next step (Roadmap)."
        bodyClassName="p-0"
        actions={
          <FilterChips<EntryKind | "all">
            label="Entry type"
            value={kind}
            onChange={setKind}
            options={[
              { value: "all", label: "All", count: entries.length },
              { value: "diesel", label: "Diesel", count: count("diesel") },
              { value: "reefer", label: "Reefer", count: count("reefer") },
              { value: "odometer", label: "Odometer", count: count("odometer") },
            ]}
          />
        }
      >
        {shown.length === 0 ? (
          <EmptyState icon={ClipboardList} title="No entries yet" text="Entries you save with the forms above show here." />
        ) : (
          <DataTable
            head={
              <>
                <th className={TH}>Saved</th>
                <th className={TH}>Type</th>
                <th className={TH}>Vehicle</th>
                <th className={TH}>Entry</th>
                <th className={TH}>By</th>
                <th className={TH}>
                  <span className="sr-only">Remove</span>
                </th>
              </>
            }
          >
            {shown.map((e) => (
              <tr key={e.id}>
                <td className={TD}>{dayTime(e.at)}</td>
                <td className={TD}>{ENTRY_LABEL[e.kind]}</td>
                <td className={`${TD} font-medium`}>{regOf(view.vehicleById.get(e.vehicleId), "Not in this demo day")}</td>
                <td className={TD} data-wrap>
                  {entrySummary(e)}
                  {e.kind === "reefer" && <span className="text-ink-3"> · read {dayTime(e.readAt)}</span>}
                </td>
                <td className={TD}>{e.by}</td>
                <td className={`${TD} text-right`}>
                  <Button size="icon-xs" variant="ghost" aria-label={`Remove this ${ENTRY_LABEL[e.kind].toLowerCase()} entry`} onClick={() => setStored(e.id, null)}>
                    <Trash2 aria-hidden />
                  </Button>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>
    </div>
  );
}
