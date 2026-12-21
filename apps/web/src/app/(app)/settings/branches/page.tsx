"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BranchItem } from "@vms/contracts";
import { Building, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { FormRow, SheetForm } from "@/components/common/sheet-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useBranches, useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { orNull, useFormState } from "@/lib/forms";
import { QueryError } from "@/components/common/query-error";

function BranchForm({ branch, onClose }: { branch?: BranchItem; onClose: () => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const f = useFormState({
    code: branch?.code ?? "",
    name: branch?.name ?? "",
    city: branch?.address.city ?? "",
    state: branch?.address.state ?? "",
    gstin: branch?.gstin ?? "",
    phone: branch?.phone ?? "",
    status: branch?.status ?? "active",
  });
  const v = f.values;
  const save = useMutation({
    mutationFn: () => {
      const body = { code: v.code, name: v.name, address: { city: orNull(v.city), state: orNull(v.state), country: "IN" }, gstin: orNull(v.gstin), phone: orNull(v.phone) };
      return branch ? api(`/branches/${branch.id}`, { method: "PATCH", body: { ...body, status: v.status, version: branch.version } }) : api("/branches", { method: "POST", body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [tenant, "branches"] });
      toast.success(branch ? "Branch updated" : "Branch added");
      onClose();
    },
    onError: f.fail,
  });
  return (
    <SheetForm open onOpenChange={(o) => !o && onClose()} title={branch ? `Edit ${branch.name}` : "Add branch"} busy={save.isPending} error={f.formError} onSubmit={() => save.mutate()}>
      <FormRow>
        <Field label="Name" error={f.errors.name}>{(id) => <TextInput id={id} value={v.name} onChange={f.set("name")} autoFocus />}</Field>
        <Field label="Code" error={f.errors.code}>{(id) => <TextInput id={id} value={v.code} onChange={f.set("code")} />}</Field>
      </FormRow>
      <FormRow>
        <Field label="City">{(id) => <TextInput id={id} value={v.city} onChange={f.set("city")} />}</Field>
        <Field label="State">{(id) => <TextInput id={id} value={v.state} onChange={f.set("state")} />}</Field>
      </FormRow>
      <FormRow>
        <Field label="GSTIN (state registration)" error={f.errors.gstin} hint="Printed on invoices raised from this branch">
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.gstin} onChange={f.set("gstin")} maxLength={15} />}
        </Field>
        <Field label="Phone" error={f.errors.phone}>{(id) => <TextInput id={id} type="tel" value={v.phone} onChange={f.set("phone")} placeholder="+91" />}</Field>
      </FormRow>
    </SheetForm>
  );
}

export default function BranchesPage() {
  const can = useCan();
  const branches = useBranches();
  const [editing, setEditing] = useState<BranchItem | "new" | null>(null);
  const manage = can("tenant.settings.update");
  return (
    <>
      <PageHeader
        title="Branches"
        description="Your operating locations. Vehicles and drivers have a home branch; GST invoices carry the branch GSTIN."
        actions={manage && <Button onClick={() => setEditing("new")}><Plus aria-hidden /> Add branch</Button>}
      />
      {branches.isError && !branches.data ? (
        <QueryError query={branches} what="Branches" />
      ) : branches.isLoading ? (
        <Skeleton className="h-40 rounded-2xl" />
      ) : !branches.data?.length ? (
        <div className="vms-card"><EmptyState icon={Building} title="No branches" text="Add your depots and offices." /></div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
          {branches.data.map((b) => (
            <button key={b.id} type="button" disabled={!manage} onClick={() => setEditing(b)} className="vms-card vms-interactive p-5 text-left disabled:cursor-default">
              <div className="flex items-center justify-between">
                <p className="text-[0.9375rem] font-semibold">{b.name}</p>
                <span className="num inline-flex h-[1.375rem] items-center rounded-full bg-surface-inset px-2.5 text-xs font-semibold text-ink-2">{b.code}</span>
              </div>
              <p className="mt-1 text-sm text-ink-3">{[b.address.city, b.address.state].filter(Boolean).join(", ") || "—"}{b.status === "inactive" ? " · inactive" : ""}</p>
              <p className="mt-3 text-sm">
                <span className="num font-semibold">{b.counts.vehicles}</span> vehicles · <span className="num font-semibold">{b.counts.drivers}</span> drivers
              </p>
            </button>
          ))}
        </div>
      )}
      {editing && <BranchForm branch={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
