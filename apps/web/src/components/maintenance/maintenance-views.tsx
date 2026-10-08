"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { ComponentItem, Page, PlanItem, WorkOrderDetail, WorkOrderItem } from "@vms/contracts";
import { CircleDot, Plus, Wrench } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, Panel, Skeleton } from "@/components/common/page";
import { FilterChips, StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CompleteDialog, ComponentDialog, CONDITION, DUE_STATUS, dueText, intervalText, PlanDialog, useInvalidateMaintenance, WORK_ORDER_STATUS, WorkOrderDialog } from "./maintenance-ui";

/** Service plans with how soon each is due; a work order is one click away. */
export function PlansPanel({ vehicleId, dueOnly, title }: { vehicleId?: string; dueOnly?: boolean; title: string }) {
  const tenant = useTenantKey();
  const can = useCan();
  const [adding, setAdding] = useState(false);
  const [ordering, setOrdering] = useState<PlanItem | null>(null);
  const [filter, setFilter] = useState<"due" | "all">(dueOnly ? "due" : "all");
  const plans = useQuery({
    queryKey: [tenant, "maintenance", "plans", vehicleId ?? "all", filter],
    queryFn: () => api<PlanItem[]>("/maintenance/plans", { query: { vehicleId, due: filter } }),
  });
  return (
    <Panel
      title={title}
      description="Due by date or distance, whichever comes first."
      actions={
        <div className="flex flex-wrap gap-2">
          {!vehicleId && (
            <FilterChips
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "due", label: "Due & overdue" },
                { value: "all", label: "All plans" },
              ]}
            />
          )}
          {can("maintenance.manage") && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Plan
            </Button>
          )}
        </div>
      }
      bodyClassName="p-0"
    >
      {plans.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !plans.data?.length ? (
        <EmptyState icon={Wrench} title={filter === "due" ? "Nothing due" : "No service plans"} text={filter === "due" ? "Every vehicle is serviced on time." : "Add oil changes, services and inspections to schedule them."} />
      ) : (
        <ul className="max-h-[560px] divide-y divide-border overflow-auto" data-testid="maintenance-plans">
          {plans.data.map((p) => (
            <li key={p.id} className={cn("flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center", p.status === "paused" && "opacity-60")}>
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">
                  {p.name}
                  {!vehicleId && (
                    <>
                      {" · "}
                      <Link href={`/vehicles/view?id=${p.vehicle.id}&tab=maintenance`} className="hover:underline">
                        {formatRegistration(p.vehicle.registrationNumber)}
                      </Link>
                    </>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {intervalText(p)} · last {p.lastDoneOn ? formatDate(p.lastDoneOn) : "—"}
                  {p.lastDoneKm && ` at ${Number(p.lastDoneKm).toLocaleString("en-IN")} km`} · next {p.nextDueOn ? formatDate(p.nextDueOn) : ""}
                  {p.nextDueKm && ` / ${Number(p.nextDueKm).toLocaleString("en-IN")} km`}
                  {!vehicleId && ` · ${p.vendor.name}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className={cn("text-xs tabular-nums", p.dueStatus === "overdue" ? "text-status-critical" : "text-muted-foreground")}>{dueText(p)}</span>
                <StatusPill styles={DUE_STATUS} value={p.dueStatus} />
                {can("maintenance.manage") &&
                  (p.openWorkOrderId ? (
                    <span className="text-xs text-muted-foreground">Work order open</span>
                  ) : (
                    <Button size="sm" variant={p.dueStatus === "ok" ? "ghost" : "outline"} onClick={() => setOrdering(p)}>
                      Work order
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding && <PlanDialog vehicleId={vehicleId} onClose={() => setAdding(false)} />}
      {ordering && <WorkOrderDialog plan={ordering} onClose={() => setOrdering(null)} />}
    </Panel>
  );
}

export function WorkOrderSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateMaintenance();
  const [editing, setEditing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const q = useQuery({ queryKey: [tenant, "maintenance", "work-order", id], queryFn: () => api<WorkOrderDetail>(`/maintenance/work-orders/${id}`) });
  const act = useMutation({
    mutationFn: (action: "start" | "cancel" | "reopen") => api<WorkOrderDetail>(`/maintenance/work-orders/${id}/action`, { method: "POST", body: { action, version: q.data!.version } }),
    onSuccess: () => invalidate(),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const w = q.data;
  const manage = can("maintenance.manage");
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg" data-testid="work-order-sheet">
        {!w ? (
          <Skeleton className="m-6 h-64" />
        ) : (
          <>
            <SheetHeader className="border-b border-border p-5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill styles={WORK_ORDER_STATUS} value={w.status} />
                <span className="text-xs text-muted-foreground">
                  {w.number} · {w.kind === "preventive" ? "Service" : "Repair"} · {w.priority}
                </span>
              </div>
              <SheetTitle className="text-lg">{w.title}</SheetTitle>
              <SheetDescription>
                {formatRegistration(w.vehicle.registrationNumber)} · {w.vendor.name}
                {w.supplier && ` · ${w.supplier.name}`}
                {w.plan && ` · plan "${w.plan.name}"`}
              </SheetDescription>
            </SheetHeader>
            <div className="grid gap-5 p-5 text-sm">
              {w.description && <p>{w.description}</p>}
              <table className="w-full" data-testid="work-order-lines">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 font-medium">Item</th>
                    <th className="py-1 text-right font-medium">Qty</th>
                    <th className="py-1 text-right font-medium">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {w.lines.map((l) => (
                    <tr key={l.id} className="border-t border-border">
                      <td className="py-1.5">
                        {l.description}
                        <span className="block text-xs text-muted-foreground">{l.kind === "part" ? "Part" : "Labour"}</span>
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{Number(l.quantity)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatMoney(l.amount)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-border text-muted-foreground">
                    <td className="py-1.5" colSpan={2}>
                      Parts {formatMoney(w.partsCost)} · labour {formatMoney(w.labourCost)} · GST {formatMoney(w.taxAmount)}
                    </td>
                    <td className="py-1.5 text-right font-semibold text-foreground tabular-nums">{formatMoney(w.total)}</td>
                  </tr>
                </tbody>
              </table>
              <dl className="grid grid-cols-2 gap-3">
                {w.scheduledOn && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Scheduled</dt>
                    <dd>{formatDate(w.scheduledOn)}</dd>
                  </div>
                )}
                {w.completedAt && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Completed</dt>
                    <dd>{formatDate(w.completedAt.slice(0, 10))}</dd>
                  </div>
                )}
                {w.odometerKm && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Odometer</dt>
                    <dd>{Number(w.odometerKm).toLocaleString("en-IN")} km</dd>
                  </div>
                )}
                {w.financeEntryId && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Cost</dt>
                    <dd>Posted to the vehicle&apos;s P&L</dd>
                  </div>
                )}
              </dl>
              {w.resolution && <p className="rounded-lg bg-muted/60 px-3 py-2">{w.resolution}</p>}
              {manage && (
                <div className="flex flex-wrap gap-2">
                  {(w.status === "open" || w.status === "in_progress") && (
                    <>
                      <Button variant="outline" onClick={() => setEditing(true)}>
                        Edit
                      </Button>
                      {w.status === "open" && (
                        <Button variant="outline" onClick={() => act.mutate("start")} disabled={act.isPending}>
                          Start
                        </Button>
                      )}
                      <Button onClick={() => setCompleting(true)}>Complete</Button>
                      <Button variant="ghost" onClick={() => act.mutate("cancel")} disabled={act.isPending}>
                        Cancel
                      </Button>
                    </>
                  )}
                  {w.status === "cancelled" && (
                    <Button variant="outline" onClick={() => act.mutate("reopen")} disabled={act.isPending}>
                      Reopen
                    </Button>
                  )}
                </div>
              )}
            </div>
            {editing && <WorkOrderDialog order={w} onClose={() => setEditing(false)} />}
            {completing && <CompleteDialog order={w} onClose={() => setCompleting(false)} />}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function WorkOrdersPanel({ vehicleId }: { vehicleId?: string }) {
  const tenant = useTenantKey();
  const can = useCan();
  const [status, setStatus] = useState<"active" | "completed" | "all">("active");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: [tenant, "maintenance", "work-orders", vehicleId ?? "all", status],
    queryFn: () => api<Page<WorkOrderItem>>("/maintenance/work-orders", { query: { vehicleId, status: status === "all" ? undefined : status, limit: 100 } }),
  });
  return (
    <Panel
      title="Work orders"
      actions={
        <div className="flex flex-wrap gap-2">
          <FilterChips
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: "active", label: "Open" },
              { value: "completed", label: "History" },
              { value: "all", label: "All" },
            ]}
          />
          {can("maintenance.manage") && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Work order
            </Button>
          )}
        </div>
      }
      bodyClassName="p-0"
    >
      {list.isLoading ? (
        <Skeleton className="m-5 h-40" />
      ) : !list.data?.items.length ? (
        <EmptyState icon={Wrench} title={status === "active" ? "No open work" : "No work orders"} text="Services and repairs appear here with their parts, labour and cost." />
      ) : (
        <ul className="max-h-[560px] divide-y divide-border overflow-auto" data-testid="work-orders">
          {list.data.items.map((w) => (
            <li key={w.id}>
              <button type="button" className="flex w-full flex-col gap-2 px-4 py-2.5 text-left hover:bg-muted/40 sm:flex-row sm:items-center" onClick={() => setOpen(w.id)}>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block font-medium">
                    {w.number} · {w.title}
                    {!vehicleId && ` · ${formatRegistration(w.vehicle.registrationNumber)}`}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {w.kind === "preventive" ? "Service" : "Repair"}
                    {w.priority === "urgent" && <span className="text-status-critical"> · urgent</span>}
                    {w.supplier && ` · ${w.supplier.name}`}
                    {w.completedAt ? ` · done ${formatDate(w.completedAt.slice(0, 10))}` : w.scheduledOn ? ` · scheduled ${formatDate(w.scheduledOn)}` : ""}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-sm tabular-nums">{formatMoney(w.total)}</span>
                  <StatusPill styles={WORK_ORDER_STATUS} value={w.status} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && <WorkOrderDialog vehicleId={vehicleId} onClose={() => setAdding(false)} />}
      {open && <WorkOrderSheet id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

export function ComponentsPanel({ vehicleId }: { vehicleId?: string }) {
  const tenant = useTenantKey();
  const can = useCan();
  const [editing, setEditing] = useState<ComponentItem | "new" | null>(null);
  const [status, setStatus] = useState<"fitted" | "removed">("fitted");
  const list = useQuery({ queryKey: [tenant, "maintenance", "components", vehicleId ?? "all", status], queryFn: () => api<ComponentItem[]>("/maintenance/components", { query: { vehicleId, status } }) });
  const items = vehicleId ? list.data : list.data?.filter((c) => c.condition === "worn" || c.condition === "replace" || status === "removed");
  return (
    <Panel
      title={vehicleId ? "Tyres and battery" : "Tyres and batteries to watch"}
      description={vehicleId ? "Position, condition and life of each." : "Worn or due for replacement across the fleet."}
      actions={
        <div className="flex flex-wrap gap-2">
          <FilterChips
            label="Show"
            value={status}
            onChange={setStatus}
            options={[
              { value: "fitted", label: "Fitted" },
              { value: "removed", label: "Removed" },
            ]}
          />
          {can("maintenance.manage") && (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus aria-hidden /> Fit
            </Button>
          )}
        </div>
      }
      bodyClassName="p-0"
    >
      {list.isLoading ? (
        <Skeleton className="m-5 h-32" />
      ) : !items?.length ? (
        <EmptyState icon={CircleDot} title="Nothing to show" text={vehicleId ? "Fit tyres and a battery to track their life." : "No tyre or battery needs attention."} />
      ) : (
        <ul className="max-h-[560px] divide-y divide-border overflow-auto text-sm" data-testid="components">
          {items.slice(0, 200).map((c) => (
            <li key={c.id}>
              <button type="button" className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/40" onClick={() => can("maintenance.manage") && setEditing(c)}>
                <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{c.kind === "tyre" ? c.position : "BATT"}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    {[c.brand, c.model].filter(Boolean).join(" ")} · {c.serialNumber}
                    {!vehicleId && ` · ${formatRegistration(c.vehicle.registrationNumber)}`}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {Math.round(c.ageDays / 30)} months{c.kmRun !== null && ` · ${c.kmRun.toLocaleString("en-IN")} km`}
                    {c.treadMm && ` · tread ${c.treadMm} mm`}
                  </span>
                </span>
                <StatusPill styles={CONDITION} value={c.condition} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing && <ComponentDialog vehicleId={vehicleId} component={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </Panel>
  );
}

/** Vehicle 360: this vehicle's plans, work orders, tyres and battery. */
export function VehicleMaintenancePanel({ vehicleId }: { vehicleId: string }) {
  return (
    <div className="grid gap-3">
      <PlansPanel vehicleId={vehicleId} title="Service plans" />
      <div className="grid gap-3 xl:grid-cols-2">
        <WorkOrdersPanel vehicleId={vehicleId} />
        <ComponentsPanel vehicleId={vehicleId} />
      </div>
    </div>
  );
}
