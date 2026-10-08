"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { CustomerDetail, Page } from "@vms/contracts";
import { Building2, MapPin, Plus, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { PartyForm } from "@/components/master/party-form";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";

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
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CustomerDetail | null>(null);
  const q = useQuery({ queryKey: [tenant, "customers", "list", search], queryFn: () => api<Page<CustomerRow>>("/customers", { query: { search, limit: 200 } }) });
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
          can("customer.manage") && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Add customer
            </Button>
          )
        }
      />
      <div className="relative mb-4 max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <TextInput aria-label="Search customers" placeholder="Name or code" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="vms-card overflow-hidden">
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : !q.data?.items.length ? (
          <EmptyState icon={Building2} title="No customers" text="Add customers to plan trips and raise invoices for them." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">Customer</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">City</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">GSTIN</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">Sites</th>
                  <th scope="col" className="px-4 py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {q.data.items.map((c) => (
                  <tr key={c.id} className="hover:bg-muted/40">
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{c.name}</p>
                      <p className="text-xs text-muted-foreground">{c.code}</p>
                    </td>
                    <td className="px-3 py-3">{c.city ?? "—"}</td>
                    <td className="px-3 py-3 font-mono text-xs">{c.gstin ?? "—"}</td>
                    <td className="px-3 py-3">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="size-3.5 text-muted-foreground" aria-hidden /> {c.sites}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {can("customer.manage") && (
                        <Button size="sm" variant="ghost" onClick={() => open.mutate(c.id)}>
                          Edit
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {adding && <PartyForm kind="customer" open={adding} onOpenChange={setAdding} />}
      {editing && <PartyForm key={editing.id + editing.version} kind="customer" open onOpenChange={(o) => !o && setEditing(null)} party={editing} />}
    </>
  );
}
