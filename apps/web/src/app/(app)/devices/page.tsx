"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type DeviceInput, type DeviceItem, FUEL_SENSOR_TYPES, type Page } from "@vms/contracts";
import { isValidImei } from "@vms/domain";
import { Cpu, Fuel, Plus, Radio, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { FormRow, SheetForm } from "@/components/common/sheet-form";
import { DEVICE_STATUS, FilterChips, StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatRegistration } from "@/lib/format";
import { orNull, useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";

function DeviceForm({ open, onOpenChange, kind }: { open: boolean; onOpenChange: (o: boolean) => void; kind: "gps" | "fuel_sensor" }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const f = useFormState({ provider: kind === "gps" ? "teltonika" : "", identifier: "", model: "", simNumber: "", simProvider: "", sensorType: "capacitive", tankCapacityLitres: "", notes: "" });
  const v = f.values;
  const save = useMutation({
    mutationFn: () => {
      const body: DeviceInput = {
        kind,
        provider: v.provider,
        identifier: v.identifier.trim(),
        model: orNull(v.model),
        simNumber: orNull(v.simNumber),
        simProvider: orNull(v.simProvider),
        notes: orNull(v.notes),
        ...(kind === "fuel_sensor" ? { sensorType: v.sensorType as DeviceInput["sensorType"], tankCapacityLitres: orNull(v.tankCapacityLitres) } : {}),
      };
      return api<DeviceItem>("/devices", { method: "POST", body });
    },
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: [tenant, "devices"] });
      toast.success(`${d.identifier} registered`);
      onOpenChange(false);
      f.reset();
    },
    onError: f.fail,
  });
  const imeiWarning = kind === "gps" && /^\d{15}$/.test(v.identifier) && !isValidImei(v.identifier) ? "This IMEI fails its check digit — check for a typo" : undefined;
  return (
    <SheetForm
      open={open}
      onOpenChange={onOpenChange}
      title={kind === "gps" ? "Register GPS device" : "Register fuel sensor"}
      description="Telemetry from this device is routed to whichever vehicle it is installed in."
      busy={save.isPending}
      error={f.formError}
      submitLabel="Register"
      onSubmit={() => {
        f.clearErrors();
        save.mutate();
      }}
    >
      <FormRow>
        <Field label="Provider" error={f.errors.provider} hint="Short key, e.g. teltonika, itriangle">
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.provider} onChange={f.set("provider")} />}
        </Field>
        <Field label={kind === "gps" ? "IMEI / device ID" : "Serial number"} error={f.errors.identifier ?? imeiWarning}>
          {(id) => <TextInput id={id} value={v.identifier} onChange={f.set("identifier")} className="font-mono" autoFocus />}
        </Field>
      </FormRow>
      <Field label="Model" error={f.errors.model}>
        {(id) => <TextInput id={id} value={v.model} onChange={f.set("model")} />}
      </Field>
      {kind === "gps" ? (
        <FormRow>
          <Field label="SIM number" error={f.errors.simNumber}>
            {(id) => <TextInput id={id} value={v.simNumber} onChange={f.set("simNumber")} />}
          </Field>
          <Field label="SIM provider" error={f.errors.simProvider}>
            {(id) => <TextInput id={id} value={v.simProvider} onChange={f.set("simProvider")} />}
          </Field>
        </FormRow>
      ) : (
        <FormRow>
          <Field label="Sensor type" error={f.errors.sensorType}>
            {(id) => (
              <NativeSelect id={id} value={v.sensorType} onChange={f.set("sensorType")}>
                {FUEL_SENSOR_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace("_", " ")}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Tank capacity (litres)" error={f.errors.tankCapacityLitres}>
            {(id) => <TextInput id={id} value={v.tankCapacityLitres} onChange={f.set("tankCapacityLitres")} inputMode="decimal" />}
          </Field>
        </FormRow>
      )}
    </SheetForm>
  );
}

export default function DevicesPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const qc = useQueryClient();
  const [kind, setKind] = useState<"gps" | "fuel_sensor">("gps");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: [tenant, "devices", "list", kind, status, search],
    queryFn: () => api<Page<DeviceItem>>("/devices", { query: { kind, status: status === "all" ? undefined : status, search, limit: 200 } }),
    placeholderData: keepPreviousData,
  });
  const update = useMutation({
    mutationFn: ({ d, next }: { d: DeviceItem; next: "in_stock" | "faulty" | "retired" }) => api<DeviceItem>(`/devices/${d.id}`, { method: "PATCH", body: { status: next, version: d.version } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [tenant, "devices"] }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Devices"
        description="GPS trackers and fuel sensors: stock, installations and history. Live data arrives in Phases 4–5."
        actions={
          can("device.manage") && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Register {kind === "gps" ? "GPS device" : "fuel sensor"}
            </Button>
          )
        }
      />
      <div role="tablist" aria-label="Device type" className="mb-4 flex gap-1 border-b border-border">
        {(
          [
            { key: "gps", label: "GPS trackers", icon: Radio },
            { key: "fuel_sensor", label: "Fuel sensors", icon: Fuel },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={kind === t.key}
            onClick={() => setKind(t.key)}
            className={cn("inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground", kind === t.key && "border-primary text-foreground")}
          >
            <t.icon className="size-4" aria-hidden /> {t.label}
          </button>
        ))}
      </div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <TextInput aria-label="Search devices" placeholder="IMEI, serial, model or SIM" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <FilterChips
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All" },
            { value: "installed", label: "Installed" },
            { value: "in_stock", label: "In stock" },
            { value: "faulty", label: "Faulty" },
            { value: "retired", label: "Retired" },
          ]}
        />
      </div>
      <div className="vms-card overflow-hidden">
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : !q.data?.items.length ? (
          <EmptyState icon={Cpu} title="No devices" text="Register GPS trackers and fuel sensors, then install them from the vehicle page." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-5 py-2.5 font-medium">{kind === "gps" ? "IMEI / ID" : "Serial"}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Provider / model</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{kind === "gps" ? "SIM" : "Tank"}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Vehicle</th>
                  <th scope="col" className="px-5 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {q.data.items.map((d) => (
                  <tr key={d.id} className="hover:bg-muted/40">
                    <td className="px-5 py-2.5 font-mono">{d.identifier}</td>
                    <td className="px-3 py-2.5">
                      {d.provider}
                      {d.model ? <span className="text-muted-foreground"> · {d.model}</span> : null}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">{kind === "gps" ? [d.simProvider, d.simNumber].filter(Boolean).join(" · ") || "—" : d.tankCapacityLitres ? `${Number(d.tankCapacityLitres)} L` : "—"}</td>
                    <td className="px-3 py-2.5">
                      <StatusPill styles={DEVICE_STATUS} value={d.status} />
                    </td>
                    <td className="px-3 py-2.5">
                      {d.vehicle ? (
                        <Link href={`/vehicles/view?id=${d.vehicle.id}`} className="text-primary hover:underline">
                          {formatRegistration(d.vehicle.registrationNumber)}
                        </Link>
                      ) : (
                        "—"
                      )}
                      {d.vehicle && <span className="block text-xs text-muted-foreground">since {formatDate(d.vehicle.since)}</span>}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      {can("device.manage") && d.status !== "installed" && (
                        <NativeSelect
                          aria-label={`Change status of ${d.identifier}`}
                          className="h-8 w-32 text-xs"
                          value={d.status}
                          onChange={(e) => update.mutate({ d, next: e.target.value as "in_stock" | "faulty" | "retired" })}
                        >
                          <option value="in_stock">In stock</option>
                          <option value="faulty">Faulty</option>
                          <option value="retired">Retired</option>
                        </NativeSelect>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {adding && <DeviceForm open={adding} onOpenChange={setAdding} kind={kind} />}
    </>
  );
}
