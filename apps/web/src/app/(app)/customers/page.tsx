"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { CustomerDetail, Page } from "@vms/contracts";
import { Building2, MapPin, Plus, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TextInput } from "@/components/common/field";
import { DataTable, EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { ExportExcelButton } from "@/components/common/export-excel-button";
import { PartyForm } from "@/components/master/party-form";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { useSearchTerm } from "@/lib/use-debounced";
import { QueryError } from "@/components/common/query-error";

interface CustomerRow {
  id: string;
  code: string;
  name: string;
  city: string | null;
  gstin: string | null;
  status: string;
  sites: number;
}

export default function CustomersPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const { term, inputProps: searchProps } = useSearchTerm();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CustomerDetail | null>(null);
  const q = useQuery({ queryKey: [tenant, "customers", "list", term], queryFn: ({ signal }) => api<Page<CustomerRow>>("/customers", { query: { search: term, limit: 200 }, signal }) });
  const open = useMutation({
    mutationFn: (id: string) => api<CustomerDetail>(`/customers/${id}`),
    onSuccess: setEditing,
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Customers"
        description="Who you deliver for: billing details and pickup / delivery sites."
        actions={
          <>
            <ExportExcelButton path="/customers/export" name="customers" permission="customer.read" query={{ search: term || undefined }} />
            {can("customer.manage") && (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden /> Add customer
              </Button>
            )}
          </>
        }
      />
      <div className="relative mb-4 max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-4 size-[1.125rem] -translate-y-1/2 text-ink-3" aria-hidden />
        <TextInput aria-label="Search customers" placeholder="Name or code" className="rounded-full border-transparent bg-surface-warm pl-11" {...searchProps} />
      </div>
      <div className="vms-card overflow-hidden">
        {q.isError && !q.data ? (
          <QueryError query={q} what="Customers" card={false} />
        ) : q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : !q.data?.items.length ? (
          <EmptyState icon={Building2} title="No customers" text="Add customers to plan trips and raise invoices for them." />
        ) : (
          <DataTable
            head={
              <>
                <th scope="col" className="h-10 px-4 font-medium">Customer</th>
                <th scope="col" className="h-10 px-3 font-medium">City</th>
                <th scope="col" className="h-10 px-3 font-medium">GSTIN</th>
                <th scope="col" className="h-10 px-3 font-medium">Sites</th>
                <th scope="col" className="h-10 px-4"><span className="sr-only">Actions</span></th>
              </>
            }
          >
            {q.data.items.map((c) => (
              <tr key={c.id} className="hover:bg-[var(--row-hover)]">
                <td className="px-4 py-3">
                  <p className="font-medium">{c.name}</p>
                  <p className="text-[0.8125rem] text-ink-3">{c.code}</p>
                </td>
                <td className="px-3 py-3">{c.city ?? "—"}</td>
                <td className="num px-3 py-3 text-[0.8125rem]">{c.gstin ?? "—"}</td>
                <td className="px-3 py-3">
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="size-3.5 text-muted-foreground" aria-hidden /> <span className="num">{c.sites}</span>
                  </span>
                </td>
                <td className="px-4 py-3 text-right">
                  {can("customer.manage") && (
                    <Button size="sm" variant="ghost" onClick={() => open.mutate(c.id)}>
                      Edit
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </div>
      {adding && <PartyForm kind="customer" open={adding} onOpenChange={setAdding} />}
      {editing && <PartyForm key={editing.id + editing.version} kind="customer" open onOpenChange={(o) => !o && setEditing(null)} party={editing} />}
    </>
  );
}
