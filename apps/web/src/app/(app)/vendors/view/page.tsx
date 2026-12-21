"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page, VendorDetail } from "@vms/contracts";
import type { VehicleListItem } from "@vms/contracts";
import { ArrowLeft, Handshake, Pencil, Truck, Users } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { KpiCard } from "@/components/common/kpi";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { DocAlertBadge, StatusPill, VEHICLE_STATUS } from "@/components/common/status";
import { DocumentsPanel } from "@/components/fleet/documents-panel";
import { PartyForm } from "@/components/master/party-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatPhone, formatRegistration } from "@/lib/format";

function VendorView() {
  const id = useSearchParams().get("id") ?? "";
  const tenant = useTenantKey();
  const can = useCan();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: [tenant, "vendors", "detail", id], queryFn: () => api<VendorDetail>(`/vendors/${id}`), enabled: !!id });
  const vehicles = useQuery({
    queryKey: [tenant, "vehicles", "list", { vendorId: id, preview: true }],
    queryFn: () => api<Page<VehicleListItem>>("/vehicles", { query: { vendorId: id, limit: 8 } }),
    enabled: !!id && can("vehicle.read"),
  });
  if (q.isError) return <div className="vms-card"><EmptyState icon={Handshake} title="Vendor not found" text="It may have been removed, or you do not have access." /></div>;
  if (!q.data) return <Skeleton className="h-96" />;
  const v = q.data;
  const addr = [v.address.line1, v.address.city, v.address.state, v.address.postalCode].filter(Boolean).join(", ");
  return (
    <>
      <Link href="/vendors" className="mb-4 inline-flex items-center gap-1 text-sm text-ink-3 hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> Vendors
      </Link>
      <section className="vms-card mb-4 flex flex-wrap items-start gap-4 p-5 sm:p-6">
        <span className="grid size-14 place-items-center rounded-full bg-surface-inset text-lg font-semibold">{v.code.slice(0, 3)}</span>
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="break-words text-2xl leading-[1.15] font-medium tracking-[-0.01em] sm:text-[1.75rem]">{v.name}</h1>
          <p className="mt-1 text-sm text-ink-3">
            {[v.legalName, v.gstin && `GSTIN ${v.gstin}`, v.pan && `PAN ${v.pan}`].filter(Boolean).join(" · ") || v.code}
          </p>
          <div className="mt-2">
            <StatusPill styles={{ active: { label: "Active", icon: Handshake, cls: "tone-good" }, inactive: { label: "Inactive", icon: Handshake, cls: "tone-neutral" } }} value={v.status} />
          </div>
        </div>
        {can("vendor.update") && (
          <Button variant="outline" onClick={() => setEditing(true)}>
            <Pencil aria-hidden /> Edit
          </Button>
        )}
      </section>
      <div className="mb-3 grid gap-3 sm:grid-cols-3">
        <KpiCard label="Vehicles" value={v.counts.vehicles} icon={Truck} />
        <KpiCard label="Drivers" value={v.counts.drivers} icon={Users} />
        <KpiCard label="Users" value={v.counts.users} icon={Handshake} sub="Vendor admins and operators" />
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <Panel title="Vehicles" actions={<Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/vehicles?vendorId=${v.id}`} />}>View all</Button>} bodyClassName="p-0">
          <ul className="divide-y divide-border text-sm">
            {vehicles.data?.items.map((x) => (
              <li key={x.id}>
                <Link href={`/vehicles/view?id=${x.id}`} className="flex items-center gap-3 rounded-2xl px-4 py-3 transition-colors duration-[120ms] hover:bg-[var(--row-hover)]">
                  <span className="w-32 font-semibold">{formatRegistration(x.registrationNumber)}</span>
                  <span className="flex-1 truncate text-muted-foreground">{x.driver?.name ?? "Unassigned"}</span>
                  <StatusPill styles={VEHICLE_STATUS} value={x.displayStatus} />
                  <DocAlertBadge {...x.documentAlerts} />
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="grid content-start gap-4">
          <Panel title="Contact">
            <dl className="grid gap-1 text-sm">
              <div><dt className="inline text-muted-foreground">Person: </dt><dd className="inline">{v.contactName ?? "—"}</dd></div>
              <div><dt className="inline text-muted-foreground">Phone: </dt><dd className="inline">{formatPhone(v.contactPhone)}</dd></div>
              <div><dt className="inline text-muted-foreground">Email: </dt><dd className="inline">{v.contactEmail ?? "—"}</dd></div>
              <div><dt className="inline text-muted-foreground">Address: </dt><dd className="inline">{addr || "—"}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              <Link href={`/reports?report=vehicle_pnl&vendorId=${v.id}`} className="font-medium text-primary hover:underline">
                Vendor P&L by vehicle
              </Link>{" "}
              — revenue, costs, margin and cost per km.
            </p>
          </Panel>
          <Panel title="Documents">
            <DocumentsPanel ownerType="vendor" ownerId={v.id} canManage={can("document.manage")} />
          </Panel>
        </div>
      </div>
      {editing && <PartyForm key={v.version} kind="vendor" open={editing} onOpenChange={setEditing} party={v} />}
    </>
  );
}

export default function VendorViewPage() {
  return (
    <Suspense>
      <VendorView />
    </Suspense>
  );
}
