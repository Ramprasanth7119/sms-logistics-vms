"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdvanceAccount, DriverDetail, DriverInput } from "@vms/contracts";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { FormRow, FormSection, SheetForm } from "@/components/common/sheet-form";
import { api } from "@/lib/api/client";
import { formatMoney } from "@/lib/format";
import { useBranches, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { orNull, useFormState } from "@/lib/forms";
import { useAttemptKey } from "@/lib/use-attempt-key";

export function DriverForm({ open, onOpenChange, driver, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; driver?: DriverDetail; onSaved?: (d: DriverDetail) => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const vendors = useVendorOptions();
  const branches = useBranches();
  const f = useFormState({
    vendorId: driver?.vendor.id ?? "",
    branchId: driver?.branch?.id ?? "",
    code: driver?.code ?? "",
    name: driver?.name ?? "",
    phone: driver?.phone ?? "+91",
    licenseNumber: driver?.licenseNumber ?? "",
    licenseClass: driver?.licenseClass ?? "",
    licenseExpiry: driver?.licenseExpiry ?? "",
    joiningDate: driver?.joiningDate ?? "",
    status: driver?.status ?? "active",
    ecName: driver?.emergencyContact?.name ?? "",
    ecPhone: driver?.emergencyContact?.phone ?? "",
    ecRelation: driver?.emergencyContact?.relation ?? "",
    notes: driver?.notes ?? "",
  });
  const v = f.values;
  // A driver who owes money from earlier advances should be settled before leaving (a warning, not a block).
  const owes = useQuery({
    queryKey: [tenant, "advances", "driver-owes", driver?.id],
    enabled: open && !!driver && v.status === "inactive",
    queryFn: () => api<AdvanceAccount>(`/drivers/${driver!.id}/account`),
    select: (a) => Number(a.totals.outstanding),
    retry: false,
  });
  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: () => {
      const body: DriverInput & { status?: string } = {
        vendorId: v.vendorId,
        branchId: orNull(v.branchId),
        code: v.code,
        name: v.name,
        phone: v.phone.replace(/[\s-]/g, ""),
        licenseNumber: v.licenseNumber,
        licenseClass: orNull(v.licenseClass),
        licenseExpiry: v.licenseExpiry,
        joiningDate: orNull(v.joiningDate),
        emergencyContact: v.ecName.trim() ? { name: v.ecName.trim(), phone: v.ecPhone.replace(/[\s-]/g, ""), relation: orNull(v.ecRelation) } : null,
        notes: orNull(v.notes),
      };
      return driver
        ? api<DriverDetail>(`/drivers/${driver.id}`, { method: "PATCH", body: { ...body, status: v.status, version: driver.version } })
        : api<DriverDetail>("/drivers", { method: "POST", body, idempotencyKey: attempt.get() });
    },
    onSuccess: (saved) => {
      attempt.settle();
      void qc.invalidateQueries({ queryKey: [tenant, "drivers"] });
      toast.success(driver ? "Driver updated" : `${saved.name} added`);
      onSaved?.(saved);
      onOpenChange(false);
      if (!driver) f.reset();
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
    },
  });

  return (
    <SheetForm
      open={open}
      onOpenChange={onOpenChange}
      title={driver ? `Edit ${driver.name}` : "Add driver"}
      busy={save.isPending}
      error={f.formError}
      submitLabel={driver ? "Save changes" : "Add driver"}
      onSubmit={() => {
        f.clearErrors();
        save.mutate();
      }}
    >
      <FormSection title="Driver">
        <FormRow>
          <Field label="Full name" error={f.errors.name}>
            {(id) => <TextInput id={id} value={v.name} onChange={f.set("name")} autoFocus={!driver} />}
          </Field>
          <Field label="Employee / vendor ID" error={f.errors.code}>
            {(id) => <TextInput id={id} value={v.code} onChange={f.set("code")} className="" />}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Mobile" error={f.errors.phone} hint="Used for driver app sign-in">
            {(id, d) => <TextInput id={id} aria-describedby={d} type="tel" value={v.phone} onChange={f.set("phone")} />}
          </Field>
          <Field label="Joining date" error={f.errors.joiningDate}>
            {(id) => <TextInput id={id} type="date" value={v.joiningDate} onChange={f.set("joiningDate")} />}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Truck owner" error={f.errors.vendorId}>
            {(id) => (
              <NativeSelect id={id} value={v.vendorId} onChange={f.set("vendorId")}>
                <option value="" disabled>
                  Choose truck owner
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
                {branches.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        </FormRow>
        {driver && (
          <Field label="Status" error={f.errors.status}>
            {(id) => (
              <NativeSelect id={id} value={v.status} onChange={f.set("status")}>
                <option value="active">Active</option>
                <option value="on_leave">On leave — ends the current vehicle assignment</option>
                <option value="inactive">Inactive — ends the current vehicle assignment</option>
              </NativeSelect>
            )}
          </Field>
        )}
        {driver && v.status === "inactive" && (owes.data ?? 0) > 0 && (
          <p className="text-sm font-medium text-status-warning" data-testid="driver-owes-warning">
            This driver still owes {formatMoney(String(owes.data))} from advances. Settle it (cash return, next advance or pay deduction) before they leave. You can still save.
          </p>
        )}
      </FormSection>
      <FormSection title="Driving licence">
        <FormRow>
          <Field label="Licence number" error={f.errors.licenseNumber}>
            {(id) => <TextInput id={id} value={v.licenseNumber} onChange={f.set("licenseNumber")} className="" />}
          </Field>
          <Field label="Class" error={f.errors.licenseClass} hint="e.g. HTV, LMV-TR">
            {(id, d) => <TextInput id={id} aria-describedby={d} value={v.licenseClass} onChange={f.set("licenseClass")} />}
          </Field>
        </FormRow>
        <Field label="Valid until" error={f.errors.licenseExpiry}>
          {(id) => <TextInput id={id} type="date" value={v.licenseExpiry} onChange={f.set("licenseExpiry")} />}
        </Field>
      </FormSection>
      <FormSection title="Emergency contact">
        <FormRow>
          <Field label="Name" error={f.errors["emergencyContact.name"]}>
            {(id) => <TextInput id={id} value={v.ecName} onChange={f.set("ecName")} />}
          </Field>
          <Field label="Phone" error={f.errors["emergencyContact.phone"]}>
            {(id) => <TextInput id={id} type="tel" value={v.ecPhone} onChange={f.set("ecPhone")} placeholder="+91" />}
          </Field>
        </FormRow>
        <Field label="Relation" error={f.errors["emergencyContact.relation"]}>
          {(id) => <TextInput id={id} value={v.ecRelation} onChange={f.set("ecRelation")} />}
        </Field>
      </FormSection>
    </SheetForm>
  );
}
