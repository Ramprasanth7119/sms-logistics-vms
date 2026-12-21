"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateTenantRequest, Page, TenantItem } from "@vms/contracts";
import { Building2, Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DataTable, EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, errorMessage } from "@/lib/api/client";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { QueryError } from "@/components/common/query-error";

function CreateTenantDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: "", slug: "", countryCode: "IN", adminName: "", adminEmail: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const attempt = useAttemptKey();
  const mutation = useMutation({
    mutationFn: (body: CreateTenantRequest) => api<TenantItem>("/platform/tenants", { method: "POST", body, idempotencyKey: attempt.get() }),
    onSuccess: (t) => {
      attempt.settle();
      void qc.invalidateQueries({ queryKey: ["platform", "tenants"] });
      toast.success(`${t.name} created — invitation sent to the admin`);
      onOpenChange(false);
      setForm({ name: "", slug: "", countryCode: "IN", adminName: "", adminEmail: "" });
    },
    onError: (err) => {
      attempt.settle(err);
      setErrors(err instanceof ApiError && err.code === "validation_failed" ? err.fieldErrors() : { form: errorMessage(err) });
    },
  });
  const india = form.countryCode === "IN";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New organization</DialogTitle>
          <DialogDescription>Creates an isolated tenant and invites its first Tenant Admin by email.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setErrors({});
            mutation.mutate({
              name: form.name,
              slug: form.slug,
              countryCode: form.countryCode as "IN" | "AE",
              currency: india ? "INR" : "AED",
              timezone: india ? "Asia/Kolkata" : "Asia/Dubai",
              admin: { name: form.adminName, email: form.adminEmail },
            });
          }}
        >
          {errors.form && <FormError>{errors.form}</FormError>}
          <Field label="Organization name" error={errors.name}>
            {(id) => (
              <TextInput
                id={id}
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value;
                  setForm((f) => ({ ...f, name, slug: f.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) }));
                }}
                autoFocus
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Short name (URL)" error={errors.slug} hint="Lowercase letters, digits, hyphens">
              {(id, d) => <TextInput id={id} aria-describedby={d} value={form.slug} onChange={set("slug")} />}
            </Field>
            <Field label="Country">
              {(id) => (
                <NativeSelect id={id} value={form.countryCode} onChange={set("countryCode")}>
                  <option value="IN">India (INR, IST)</option>
                  <option value="AE">UAE (AED, UTC+4)</option>
                </NativeSelect>
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Admin name" error={errors["admin.name"]}>
              {(id) => <TextInput id={id} value={form.adminName} onChange={set("adminName")} />}
            </Field>
            <Field label="Admin email" error={errors["admin.email"]}>
              {(id) => <TextInput id={id} type="email" value={form.adminEmail} onChange={set("adminEmail")} />}
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Create organization
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function TenantsPage() {
  const [open, setOpen] = useState(false);
  const tenants = useQuery({ queryKey: ["platform", "tenants"], queryFn: () => api<Page<TenantItem>>("/platform/tenants", { query: { limit: 200 } }) });
  return (
    <>
      <PageHeader
        title="Tenants"
        description="Organizations on this VMS platform. Platform administrators manage tenants but cannot see their business data."
        actions={<Button onClick={() => setOpen(true)}><Plus aria-hidden /> New organization</Button>}
      />
      <Panel bodyClassName="p-0">
        {tenants.isError && !tenants.data ? (
          <QueryError query={tenants} what="Organizations" card={false} />
        ) : tenants.isLoading ? (
          <div className="grid gap-2 px-5 py-5 sm:px-6">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : !tenants.data?.items.length ? (
          <EmptyState icon={Building2} title="No tenants yet" text="Create the first organization to get started." />
        ) : (
          <DataTable
            head={
              <>
                <th scope="col" className="h-10 px-6 font-medium">Organization</th>
                <th scope="col" className="h-10 px-3 font-medium">Country</th>
                <th scope="col" className="h-10 px-3 font-medium">Currency</th>
                <th scope="col" className="h-10 px-3 font-medium">Time zone</th>
                <th scope="col" className="h-10 px-6 font-medium">Status</th>
              </>
            }
          >
            {tenants.data.items.map((t) => (
              <tr key={t.id}>
                <td className="px-6 py-3"><p className="font-medium">{t.name}</p><p className="text-xs text-ink-3">{t.slug}</p></td>
                <td className="px-3 py-3">{t.countryCode}</td>
                <td className="px-3 py-3">{t.currency}</td>
                <td className="px-3 py-3">{t.timezone}</td>
                <td className="px-6 py-3"><span className={cn("inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold capitalize", t.status === "active" ? "tone-good" : "tone-neutral")}>{t.status}</span></td>
              </tr>
            ))}
          </DataTable>
        )}
      </Panel>
      <CreateTenantDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
