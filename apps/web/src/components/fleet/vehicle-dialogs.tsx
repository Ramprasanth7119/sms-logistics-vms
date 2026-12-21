"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeviceItem, Page, VehicleDetail } from "@vms/contracts";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { useDriverOptions, useTenantKey } from "@/lib/api/queries";
import { formatDate } from "@/lib/format";
import { SearchSelect } from "@/components/common/search-select";

function useVehicleMutation<T>(vehicle: VehicleDetail, fn: (body: T) => Promise<VehicleDetail>, done: string, onClose: () => void) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: fn,
    onSuccess: (saved) => {
      qc.setQueryData([tenant, "vehicle", vehicle.id], saved);
      void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
      void qc.invalidateQueries({ queryKey: [tenant, "vehicle", vehicle.id, "assignments"] });
      void qc.invalidateQueries({ queryKey: [tenant, "drivers"] });
      void qc.invalidateQueries({ queryKey: [tenant, "devices"] });
      toast.success(done);
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return { ...m, error, setError };
}

export function AssignDriverDialog({ vehicle, onClose }: { vehicle: VehicleDetail; onClose: () => void }) {
  const [driverId, setDriverId] = useState("");
  const [reason, setReason] = useState("");
  const drivers = useDriverOptions({ vendorId: vehicle.vendor.id, status: "active" }, { selectedId: driverId || null });
  const m = useVehicleMutation(
    vehicle,
    (body: { driverId: string; reason: string | null }) => api<VehicleDetail>(`/vehicles/${vehicle.id}/driver`, { method: "POST", body }),
    "Driver assigned",
    onClose,
  );
  const selected = drivers.items.find((d) => d.id === driverId);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{vehicle.driver ? "Change driver" : "Assign driver"}</DialogTitle>
          <DialogDescription>Active drivers of {vehicle.vendor.name}. Assigning ends the vehicle&apos;s and the driver&apos;s current assignments.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate({ driverId, reason: reason.trim() || null });
          }}
        >
          {m.error && <FormError>{m.error}</FormError>}
          <Field label="Driver">
            {(id) => (
              <SearchSelect
                id={id}
                value={driverId}
                onChange={setDriverId}
                loading={drivers.isLoading}
                placeholder="Choose a driver"
                searchPlaceholder="Name, ID or phone"
                onSearch={drivers.setSearch}
                footnote={drivers.footnote}
                options={drivers.items.map((d) => ({
                  value: d.id,
                  label: `${d.name} (${d.code})`,
                  hint: [d.vehicle ? `on ${d.vehicle.registrationNumber}` : null, d.licenseStatus === "expired" ? "licence expired" : null].filter(Boolean).join(" · ") || undefined,
                  disabled: d.licenseStatus === "expired" || d.id === vehicle.driver?.id,
                }))}
              />
            )}
          </Field>
          {selected?.vehicle && (
            <p className="tone-warning rounded-2xl px-4 py-3 text-[0.8125rem]">
              {selected.name} currently drives {selected.vehicle.registrationNumber}; that assignment will end.
            </p>
          )}
          {selected?.licenseStatus === "expiring_soon" && (
            <p className="tone-warning rounded-2xl px-4 py-3 text-[0.8125rem]">Licence expires on {formatDate(selected.licenseExpiry)}.</p>
          )}
          <Field label="Note (optional)">
            {(id) => <TextInput id={id} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Regular driver" />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!driverId || m.isPending}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Assign
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function LifecycleDialog({ vehicle, target, onClose }: { vehicle: VehicleDetail; target: "active" | "inactive" | "archived"; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const m = useVehicleMutation(
    vehicle,
    (body: { lifecycle: string; reason: string; version: number }) => api<VehicleDetail>(`/vehicles/${vehicle.id}/lifecycle`, { method: "POST", body }),
    target === "active" ? "Vehicle reactivated" : target === "inactive" ? "Vehicle deactivated" : "Vehicle archived",
    onClose,
  );
  const copy = {
    active: { title: "Reactivate vehicle", text: "The vehicle returns to the active fleet.", button: "Reactivate" },
    inactive: { title: "Deactivate vehicle", text: "Use for vehicles temporarily out of service. The current driver assignment ends.", button: "Deactivate" },
    archived: { title: "Archive vehicle", text: "Use for vehicles that have left the fleet (sold, scrapped). The driver assignment ends and devices are returned to stock.", button: "Archive" },
  }[target];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.text}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate({ lifecycle: target, reason: reason.trim(), version: vehicle.version });
          }}
        >
          {m.error && <FormError>{m.error}</FormError>}
          <Field label="Reason">
            {(id) => <TextInput id={id} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant={target === "active" ? "default" : "destructive"} disabled={reason.trim().length < 3 || m.isPending}>
              {m.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {copy.button}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function InstallDeviceDialog({ vehicle, kind, onClose }: { vehicle: VehicleDetail; kind: "gps" | "fuel_sensor"; onClose: () => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const [deviceId, setDeviceId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const stock = useQuery({
    queryKey: [tenant, "devices", "stock", kind],
    queryFn: () => api<Page<DeviceItem>>("/devices", { query: { kind, status: "in_stock", limit: 200 } }),
  });
  const install = useMutation({
    mutationFn: () => api<DeviceItem>(`/devices/${deviceId}/install`, { method: "POST", body: { vehicleId: vehicle.id } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "vehicle", vehicle.id] });
      void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
      void qc.invalidateQueries({ queryKey: [tenant, "devices"] });
      toast.success(kind === "gps" ? "GPS device installed" : "Fuel sensor installed");
      onClose();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{kind === "gps" ? "Install GPS device" : "Install fuel sensor"}</DialogTitle>
          <DialogDescription>Choose a device from stock. Register new devices on the Devices page.</DialogDescription>
        </DialogHeader>
        {error && <FormError>{error}</FormError>}
        <Field label="Device">
          {(id) => (
            <NativeSelect id={id} value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              <option value="" disabled>
                {stock.isLoading ? "Loading…" : stock.data?.items.length ? "Choose a device" : "No devices in stock"}
              </option>
              {stock.data?.items.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.identifier} · {d.provider}
                  {d.model ? ` · ${d.model}` : ""}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!deviceId || install.isPending} onClick={() => install.mutate()}>
            {install.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Install
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
