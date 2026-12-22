"use client";

import type { TripDetail } from "@vms/contracts";
import { UNBILLED_REASON_LABELS } from "@vms/contracts";
import { Panel } from "@/components/common/page";
import { PaymentPill } from "@/components/trips/trip-finance";
import { formatDate } from "@/lib/format";

/** A Trip Desk sees the payment status only: billed or not, why not, and when it is due. No amounts. */
export function DeskBilling({ trip }: { trip: TripDetail }) {
  const b = trip.billing;
  if (!b || trip.status !== "completed") return null;
  return (
    <Panel title="Payment status" description="Billing follow-up for this trip.">
      <div className="grid gap-2 text-sm">
        <PaymentPill billing={b} className="w-fit" hint />
        {b.status === "unbilled" && b.unbilledReason && <p className="text-muted-foreground">Reason: {UNBILLED_REASON_LABELS[b.unbilledReason]}</p>}
        {(b.status === "billed" || b.status === "part_paid") && b.dueDate && <p className="text-muted-foreground">Due {formatDate(b.dueDate)}</p>}
      </div>
    </Panel>
  );
}
