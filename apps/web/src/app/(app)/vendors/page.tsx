"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page, VendorSummary } from "@vms/contracts";
import { Handshake, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { TextInput } from "@/components/common/field";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { PartyForm } from "@/components/master/party-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";

const ENTITY_STATUS = {
  active: { label: "Active", icon: Handshake, cls: "bg-status-good/12 text-status-good" },
  inactive: { label: "Inactive", icon: Handshake, cls: "bg-muted text-muted-foreground" },
};

export default function VendorsPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const tenantScope = useSession((s) => s.me?.membership?.scopeType === "tenant");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: [tenant, "vendors", "list", search], queryFn: () => api<Page<VendorSummary>>("/vendors", { query: { search, limit: 200 } }) });

  return (
    <>
      <PageHeader
        title="Vendors"
        description="Fleet partners that own vehicles, employ drivers and have their own users."
        actions={
          can("vendor.create") &&
          tenantScope && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Add vendor
            </Button>
          )
        }
      />
      <div className="relative mb-4 max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <TextInput aria-label="Search vendors" placeholder="Name or code" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {q.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
      ) : !q.data?.items.length ? (
        <div className="vms-card">
          <EmptyState icon={Handshake} title="No vendors" text="Add the fleet partners whose vehicles you manage." />
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {q.data.items.map((v) => (
            <Link key={v.id} href={`/vendors/view?id=${v.id}`} className="vms-card vms-interactive vms-shine flex flex-col gap-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <span className="grid size-11 place-items-center rounded-xl bg-brand-soft text-sm font-bold text-primary">{v.code.slice(0, 3)}</span>
                <StatusPill styles={ENTITY_STATUS} value={v.status} />
              </div>
              <div>
                <p className="font-semibold">{v.name}</p>
                <p className="text-xs text-muted-foreground">{v.code}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
      {adding && <PartyForm kind="vendor" open={adding} onOpenChange={setAdding} />}
    </>
  );
}
