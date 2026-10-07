"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FUEL_TYPES, OWNERSHIP_LABELS, OWNERSHIP_TYPES, VEHICLE_TYPE_LABELS, VEHICLE_TYPES, type VehicleDetail, type VehicleInput } from "@vms/contracts";
import { normalizeRegistration, registrationError } from "@vms/domain";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { FormRow, FormSection, SheetForm } from "@/components/common/sheet-form";
import { api } from "@/lib/api/client";
import { useBranches, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useSession } from "@/lib/auth/session";
import { orNull, useFormState } from "@/lib/forms";

const EMPTY = {
  registrationNumber: "",
  vendorId: "",
  branchId: "",
  vehicleType: "hcv",
  make: "",
  model: "",
  year: "",
  capacityTonnes: "",
  fuelType: "diesel",
  tankCapacityLitres: "",
  chassisNumber: "",
  engineNumber: "",
  ownership: "owned",
  purchaseDate: "",
  purchasePrice: "",
  lessorName: "",
  leaseStart: "",
  leaseEnd: "",
  leaseMonthlyAmount: "",
  odometerKm: "",
  notes: "",
};

function fromVehicle(v: VehicleDetail): typeof EMPTY {
  return {
    registrationNumber: v.registrationNumber,
    vendorId: v.vendor.id,
    branchId: v.branch?.id ?? "",
    vehicleType: v.vehicleType,
    make: v.make ?? "",
    model: v.model ?? "",
    year: v.year ? String(v.year) : "",
    capacityTonnes: v.capacityTonnes ?? "",
    fuelType: v.fuelType,
    tankCapacityLitres: v.tankCapacityLitres ?? "",
    chassisNumber: v.chassisNumber ?? "",
    engineNumber: v.engineNumber ?? "",
    ownership: v.ownership,
    purchaseDate: v.purchaseDate ?? "",
    purchasePrice: v.purchasePrice ?? "",
    lessorName: v.lessorName ?? "",
    leaseStart: v.leaseStart ?? "",
    leaseEnd: v.leaseEnd ?? "",
    leaseMonthlyAmount: v.leaseMonthlyAmount ?? "",
    odometerKm: v.odometerKm ?? "",
    notes: v.notes ?? "",
  };
}

export function VehicleForm({ open, onOpenChange, vehicle }: { open: boolean; onOpenChange: (o: boolean) => void; vehicle?: VehicleDetail }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const country = useSession((s) => s.me?.tenant?.countryCode ?? "IN");
  const vendors = useVendorOptions();
  const branches = useBranches();
  const f = useFormState(vehicle ? fromVehicle(vehicle) : EMPTY);
  const v = f.values;

  const mutation = useMutation({
    mutationFn: (body: VehicleInput) =>
      vehicle
        ? api<VehicleDetail>(`/vehicles/${vehicle.id}`, { method: "PATCH", body: { ...body, version: vehicle.version } })
        : api<VehicleDetail>("/vehicles", { method: "POST", body, idempotencyKey: crypto.randomUUID() }),
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: [tenant, "vehicles"] });
      qc.setQueryData([tenant, "vehicle", saved.id], saved);
      toast.success(vehicle ? "Vehicle updated" : `Vehicle ${saved.registrationNumber} added`);
      onOpenChange(false);
      if (!vehicle) f.reset();
    },
    onError: f.fail,
  });

  const regHint = v.registrationNumber ? registrationError(normalizeRegistration(v.registrationNumber), country) : null;
  const leased = v.ownership === "leased";

  return (
    <SheetForm
      open={open}
      onOpenChange={(o) => {
        if (!o && !vehicle) f.reset();
        onOpenChange(o);
      }}
      title={vehicle ? `Edit ${vehicle.registrationNumber}` : "Add vehicle"}
      description="Registration, ownership and specifications. Devices, documents and drivers are managed on the vehicle page."
      busy={mutation.isPending}
      error={f.formError}
      submitLabel={vehicle ? "Save changes" : "Add vehicle"}
      onSubmit={() => {
        f.clearErrors();
        mutation.mutate({
          registrationNumber: v.registrationNumber,
          vendorId: v.vendorId,
          branchId: orNull(v.branchId),
          vehicleType: v.vehicleType as VehicleInput["vehicleType"],
          make: orNull(v.make),
          model: orNull(v.model),
          year: v.year ? Number(v.year) : null,
          capacityTonnes: orNull(v.capacityTonnes),
          fuelType: v.fuelType as VehicleInput["fuelType"],
          tankCapacityLitres: orNull(v.tankCapacityLitres),
          chassisNumber: orNull(v.chassisNumber),
          engineNumber: orNull(v.engineNumber),
          ownership: v.ownership as VehicleInput["ownership"],
          purchaseDate: orNull(v.purchaseDate),
          purchasePrice: orNull(v.purchasePrice),
          lessorName: leased ? orNull(v.lessorName) : null,
          leaseStart: leased ? orNull(v.leaseStart) : null,
          leaseEnd: leased ? orNull(v.leaseEnd) : null,
          leaseMonthlyAmount: leased ? orNull(v.leaseMonthlyAmount) : null,
          odometerKm: orNull(v.odometerKm),
          notes: orNull(v.notes),
        });
      }}
    >
      <FormSection title="Identity">
        <FormRow>
          <Field label="Registration number" error={f.errors.registrationNumber ?? (regHint && v.registrationNumber.length > 5 ? regHint : undefined)} hint="e.g. MH 12 AB 1234">
            {(id, d) => <TextInput id={id} aria-describedby={d} value={v.registrationNumber} onChange={f.set("registrationNumber")} className="uppercase" autoFocus={!vehicle} />}
          </Field>
          <Field label="Vehicle type" error={f.errors.vehicleType}>
            {(id) => (
              <NativeSelect id={id} value={v.vehicleType} onChange={f.set("vehicleType")}>
                {VEHICLE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {VEHICLE_TYPE_LABELS[t]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Vendor" error={f.errors.vendorId}>
            {(id) => (
              <NativeSelect id={id} value={v.vendorId} onChange={f.set("vendorId")}>
                <option value="" disabled>
                  Choose vendor
                </option>
                {vendors.data?.filter((x) => x.status === "active").map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Home branch" error={f.errors.branchId}>
            {(id) => (
              <NativeSelect id={id} value={v.branchId} onChange={f.set("branchId")}>
                <option value="">No branch</option>
                {branches.data?.filter((b) => b.status === "active").map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        </FormRow>
      </FormSection>

      <FormSection title="Specifications">
        <FormRow>
          <Field label="Make" error={f.errors.make}>
            {(id) => <TextInput id={id} value={v.make} onChange={f.set("make")} placeholder="Tata" />}
          </Field>
          <Field label="Model" error={f.errors.model}>
            {(id) => <TextInput id={id} value={v.model} onChange={f.set("model")} placeholder="Prima 4028.S" />}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Year" error={f.errors.year}>
            {(id) => <TextInput id={id} value={v.year} onChange={f.set("year")} inputMode="numeric" maxLength={4} />}
          </Field>
          <Field label="Payload capacity (tonnes)" error={f.errors.capacityTonnes}>
            {(id) => <TextInput id={id} value={v.capacityTonnes} onChange={f.set("capacityTonnes")} inputMode="decimal" />}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Fuel type" error={f.errors.fuelType}>
            {(id) => (
              <NativeSelect id={id} value={v.fuelType} onChange={f.set("fuelType")}>
                {FUEL_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.toUpperCase()}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Tank capacity (litres)" error={f.errors.tankCapacityLitres}>
            {(id) => <TextInput id={id} value={v.tankCapacityLitres} onChange={f.set("tankCapacityLitres")} inputMode="decimal" />}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Chassis number" error={f.errors.chassisNumber}>
            {(id) => <TextInput id={id} value={v.chassisNumber} onChange={f.set("chassisNumber")} className="uppercase" />}
          </Field>
          <Field label="Engine number" error={f.errors.engineNumber}>
            {(id) => <TextInput id={id} value={v.engineNumber} onChange={f.set("engineNumber")} className="uppercase" />}
          </Field>
        </FormRow>
        <Field label="Odometer (km)" error={f.errors.odometerKm}>
          {(id) => <TextInput id={id} value={v.odometerKm} onChange={f.set("odometerKm")} inputMode="decimal" />}
        </Field>
      </FormSection>

      <FormSection title="Ownership">
        <FormRow>
          <Field label="Ownership" error={f.errors.ownership}>
            {(id) => (
              <NativeSelect id={id} value={v.ownership} onChange={f.set("ownership")}>
                {OWNERSHIP_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {OWNERSHIP_LABELS[t]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Purchase date" error={f.errors.purchaseDate}>
            {(id) => <TextInput id={id} type="date" value={v.purchaseDate} onChange={f.set("purchaseDate")} />}
          </Field>
        </FormRow>
        <Field label="Purchase price (₹)" error={f.errors.purchasePrice}>
          {(id) => <TextInput id={id} value={v.purchasePrice} onChange={f.set("purchasePrice")} inputMode="decimal" />}
        </Field>
        {leased && (
          <>
            <Field label="Lessor" error={f.errors.lessorName}>
              {(id) => <TextInput id={id} value={v.lessorName} onChange={f.set("lessorName")} />}
            </Field>
            <FormRow>
              <Field label="Lease start" error={f.errors.leaseStart}>
                {(id) => <TextInput id={id} type="date" value={v.leaseStart} onChange={f.set("leaseStart")} />}
              </Field>
              <Field label="Lease end" error={f.errors.leaseEnd}>
                {(id) => <TextInput id={id} type="date" value={v.leaseEnd} onChange={f.set("leaseEnd")} />}
              </Field>
            </FormRow>
            <Field label="Monthly lease amount (₹)" error={f.errors.leaseMonthlyAmount}>
              {(id) => <TextInput id={id} value={v.leaseMonthlyAmount} onChange={f.set("leaseMonthlyAmount")} inputMode="decimal" />}
            </Field>
          </>
        )}
      </FormSection>

      <Field label="Notes" error={f.errors.notes}>
        {(id) => (
          <textarea
            id={id}
            value={v.notes}
            onChange={f.set("notes")}
            rows={3}
            className="w-full rounded-lg border border-input bg-card px-3 py-2 text-sm outline-none focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-primary/20"
          />
        )}
      </Field>
    </SheetForm>
  );
}
