"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type CustomerDetail, SUPPLIER_TYPES, type SupplierDetail, type VendorDetail } from "@vms/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { FormRow, FormSection, SheetForm } from "@/components/common/sheet-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { orNull, useFormState } from "@/lib/forms";
import { useAttemptKey } from "@/lib/use-attempt-key";

type Kind = "vendor" | "customer" | "supplier";
type Party = VendorDetail | CustomerDetail | SupplierDetail;

const SUPPLIER_LABELS: Record<string, string> = {
  fuel_station: "Fuel station",
  workshop: "Workshop",
  tyre: "Tyres",
  parts: "Spare parts",
  insurer: "Insurer",
  toll: "Toll / FASTag",
  other: "Other",
};

interface SiteDraft {
  id?: string;
  name: string;
  city: string;
  latitude: string;
  longitude: string;
}

/** Shared create/edit form for vendors, customers and suppliers (same profile shape). */
export function PartyForm({ kind, open, onOpenChange, onSaved, party }: { kind: Kind; open: boolean; onOpenChange: (o: boolean) => void; onSaved?: (saved: Party) => void; party?: Party }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const address = party ? ("billingAddress" in party ? party.billingAddress : party.address) : null;
  const f = useFormState({
    code: party?.code ?? "",
    name: party?.name ?? "",
    legalName: party && "legalName" in party ? (party.legalName ?? "") : "",
    gstin: party?.gstin ?? "",
    pan: party?.pan ?? "",
    contactName: party?.contactName ?? "",
    contactPhone: party?.contactPhone ?? "",
    contactEmail: party?.contactEmail ?? "",
    line1: address?.line1 ?? "",
    city: address?.city ?? "",
    state: address?.state ?? "",
    postalCode: address?.postalCode ?? "",
    paymentTermsDays: party && "paymentTermsDays" in party ? String(party.paymentTermsDays) : "30",
    notes: party?.notes ?? "",
  });
  const [types, setTypes] = useState<string[]>(party && "types" in party ? party.types : []);
  const [sites, setSites] = useState<SiteDraft[]>(
    party && "sites" in party
      ? party.sites.map((s) => ({ id: s.id, name: s.name, city: s.address.city ?? "", latitude: s.latitude?.toString() ?? "", longitude: s.longitude?.toString() ?? "" }))
      : [],
  );
  const v = f.values;
  const path = { vendor: "/vendors", customer: "/customers", supplier: "/suppliers" }[kind];
  const noun = { vendor: "vendor", customer: "customer", supplier: "supplier" }[kind];

  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: () => {
      const addr = { line1: orNull(v.line1), city: orNull(v.city), state: orNull(v.state), postalCode: orNull(v.postalCode), country: "IN" };
      const body: Record<string, unknown> = {
        code: v.code,
        name: v.name,
        gstin: orNull(v.gstin),
        pan: orNull(v.pan),
        contactName: orNull(v.contactName),
        contactPhone: orNull(v.contactPhone.replace(/[\s-]/g, "")),
        contactEmail: orNull(v.contactEmail),
        notes: orNull(v.notes),
      };
      if (kind !== "supplier") body.legalName = orNull(v.legalName);
      if (kind === "customer") {
        body.billingAddress = addr;
        body.paymentTermsDays = Number(v.paymentTermsDays || 30);
        body.sites = sites
          .filter((s) => s.name.trim())
          .map((s) => ({
            ...(s.id ? { id: s.id } : {}),
            name: s.name.trim(),
            address: { city: orNull(s.city), country: "IN" },
            latitude: s.latitude ? Number(s.latitude) : null,
            longitude: s.longitude ? Number(s.longitude) : null,
          }));
      } else {
        body.address = addr;
      }
      if (kind === "supplier") body.types = types;
      return party
        ? api<Party>(`${path}/${party.id}`, { method: "PATCH", body: { ...body, version: party.version } })
        : api<Party>(path, { method: "POST", body, idempotencyKey: attempt.get() });
    },
    onSuccess: (saved) => {
      attempt.settle();
      void qc.invalidateQueries({ queryKey: [tenant, `${noun}s`] });
      toast.success(party ? `${saved.name} updated` : `${saved.name} added`);
      onSaved?.(saved);
      onOpenChange(false);
      if (!party) f.reset();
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
      title={party ? `Edit ${party.name}` : `Add ${noun}`}
      busy={save.isPending}
      error={f.formError}
      submitLabel={party ? "Save changes" : `Add ${noun}`}
      onSubmit={() => {
        f.clearErrors();
        save.mutate();
      }}
    >
      <FormSection title="Profile">
        <FormRow>
          <Field label="Name" error={f.errors.name}>
            {(id) => <TextInput id={id} value={v.name} onChange={f.set("name")} autoFocus={!party} />}
          </Field>
          <Field label="Code" error={f.errors.code} hint="Short unique code, e.g. MRF">
            {(id, d) => <TextInput id={id} aria-describedby={d} value={v.code} onChange={f.set("code")} />}
          </Field>
        </FormRow>
        {kind !== "supplier" && (
          <Field label="Legal name" error={f.errors.legalName}>
            {(id) => <TextInput id={id} value={v.legalName} onChange={f.set("legalName")} />}
          </Field>
        )}
        {kind === "supplier" && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Supplies</legend>
            <div className="flex flex-wrap gap-2">
              {SUPPLIER_TYPES.map((t) => (
                <label key={t} className="vms-chip cursor-pointer has-[:checked]:border-primary has-[:checked]:bg-primary has-[:checked]:text-primary-foreground">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--brand)]"
                    checked={types.includes(t)}
                    onChange={() => setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]))}
                  />
                  {SUPPLIER_LABELS[t]}
                </label>
              ))}
            </div>
            {f.errors.types && <p role="alert" className="mt-1 text-xs text-status-critical">{f.errors.types}</p>}
          </fieldset>
        )}
        <FormRow>
          <Field label="GSTIN" error={f.errors.gstin}>
            {(id) => <TextInput id={id} value={v.gstin} onChange={f.set("gstin")} maxLength={15} />}
          </Field>
          <Field label="PAN" error={f.errors.pan}>
            {(id) => <TextInput id={id} value={v.pan} onChange={f.set("pan")} maxLength={10} />}
          </Field>
        </FormRow>
        {kind === "customer" && (
          <Field label="Payment terms (days)" error={f.errors.paymentTermsDays}>
            {(id) => <TextInput id={id} value={v.paymentTermsDays} onChange={f.set("paymentTermsDays")} inputMode="numeric" />}
          </Field>
        )}
      </FormSection>
      <FormSection title="Contact">
        <FormRow>
          <Field label="Contact person" error={f.errors.contactName}>
            {(id) => <TextInput id={id} value={v.contactName} onChange={f.set("contactName")} />}
          </Field>
          <Field label="Phone" error={f.errors.contactPhone}>
            {(id) => <TextInput id={id} type="tel" value={v.contactPhone} onChange={f.set("contactPhone")} placeholder="+91" />}
          </Field>
        </FormRow>
        <Field label="Email" error={f.errors.contactEmail}>
          {(id) => <TextInput id={id} type="email" value={v.contactEmail} onChange={f.set("contactEmail")} />}
        </Field>
      </FormSection>
      <FormSection title={kind === "customer" ? "Billing address" : "Address"}>
        <Field label="Street" error={f.errors["address.line1"] ?? f.errors["billingAddress.line1"]}>
          {(id) => <TextInput id={id} value={v.line1} onChange={f.set("line1")} />}
        </Field>
        <FormRow>
          <Field label="City">{(id) => <TextInput id={id} value={v.city} onChange={f.set("city")} />}</Field>
          <Field label="State">{(id) => <TextInput id={id} value={v.state} onChange={f.set("state")} />}</Field>
        </FormRow>
        <Field label="PIN code">{(id) => <TextInput id={id} value={v.postalCode} onChange={f.set("postalCode")} inputMode="numeric" maxLength={10} />}</Field>
      </FormSection>
      {kind === "customer" && (
        <FormSection title="Sites (pickup and delivery locations)">
          {sites.map((s, i) => (
            <div key={s.id ?? `new-${i}`} className="vms-tile grid gap-2 p-4">
              <div className="flex gap-2">
                <TextInput aria-label={`Site ${i + 1} name`} placeholder="Site name" value={s.name} onChange={(e) => setSites((cur) => cur.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <Button type="button" variant="ghost" size="icon" className="size-10" aria-label="Remove site" onClick={() => setSites((cur) => cur.filter((_, j) => j !== i))}>
                  <Trash2 aria-hidden />
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <TextInput aria-label="City" placeholder="City" value={s.city} onChange={(e) => setSites((cur) => cur.map((x, j) => (j === i ? { ...x, city: e.target.value } : x)))} />
                <TextInput aria-label="Latitude" placeholder="Latitude" inputMode="decimal" value={s.latitude} onChange={(e) => setSites((cur) => cur.map((x, j) => (j === i ? { ...x, latitude: e.target.value } : x)))} />
                <TextInput aria-label="Longitude" placeholder="Longitude" inputMode="decimal" value={s.longitude} onChange={(e) => setSites((cur) => cur.map((x, j) => (j === i ? { ...x, longitude: e.target.value } : x)))} />
              </div>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setSites((cur) => [...cur, { name: "", city: "", latitude: "", longitude: "" }])}>
            <Plus aria-hidden /> Add site
          </Button>
          <p className="text-xs text-muted-foreground">Coordinates become geofences in Phase 4 (pick from a map there).</p>
        </FormSection>
      )}
    </SheetForm>
  );
}

export { SUPPLIER_LABELS };
