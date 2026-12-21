"use client";

import { useQuery } from "@tanstack/react-query";
import { type Page, SUPPLIER_TYPES, type SupplierDetail } from "@vms/contracts";
import { Plus, Store } from "lucide-react";
import { useState } from "react";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { FilterChips } from "@/components/common/status";
import { PartyForm, SUPPLIER_LABELS } from "@/components/master/party-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatPhone } from "@/lib/format";
import { QueryError } from "@/components/common/query-error";

export default function SuppliersPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const [type, setType] = useState<string>("all");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SupplierDetail | null>(null);
  const q = useQuery({
    queryKey: [tenant, "suppliers", "list", type],
    queryFn: () => api<Page<SupplierDetail>>("/suppliers", { query: { type: type === "all" ? undefined : type, limit: 200 } }),
  });
  return (
    <>
      <PageHeader
        title="Suppliers"
        description="Fuel stations, workshops, tyre dealers, insurers and other parties you pay."
        actions={
          can("supplier.manage") && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Add supplier
            </Button>
          )
        }
      />
      <div className="mb-3">
        <FilterChips label="Supplier type" value={type} onChange={setType} options={[{ value: "all", label: "All" }, ...SUPPLIER_TYPES.map((t) => ({ value: t, label: SUPPLIER_LABELS[t]! }))]} />
      </div>
      {q.isError && !q.data ? (
        <QueryError query={q} what="Suppliers" />
      ) : q.isLoading ? (
        <Skeleton className="h-40" />
      ) : !q.data?.items.length ? (
        <div className="vms-card">
          <EmptyState icon={Store} title="No suppliers" text="Add a supplier once, then pick it on bills, fuel entries and work orders." />
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
          {q.data.items.map((s) => (
            <button key={s.id} type="button" onClick={() => can("supplier.manage") && setEditing(s)} className="vms-card vms-interactive p-5 text-left">
              <p className="font-semibold">{s.name}</p>
              <p className="text-xs text-muted-foreground">
                {s.code} · {[s.address.city, s.address.state].filter(Boolean).join(", ") || "—"}
              </p>
              <div className="mt-3 flex flex-wrap gap-1">
                {s.types.map((t) => (
                  <span key={t} className="tone-neutral inline-flex h-[1.375rem] items-center rounded-full px-2.5 text-xs font-semibold">
                    {SUPPLIER_LABELS[t]}
                  </span>
                ))}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">{s.contactName ? `${s.contactName} · ${formatPhone(s.contactPhone)}` : "No contact recorded"}</p>
            </button>
          ))}
        </div>
      )}
      {adding && <PartyForm kind="supplier" open={adding} onOpenChange={setAdding} />}
      {editing && <PartyForm key={editing.id + editing.version} kind="supplier" open onOpenChange={(o) => !o && setEditing(null)} party={editing} />}
    </>
  );
}
