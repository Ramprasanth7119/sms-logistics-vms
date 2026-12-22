"use client";

import { Milk, ShieldOff } from "lucide-react";
import { useSyncExternalStore } from "react";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { useSession } from "@/lib/auth/session";
import { canSeeMilk } from "@/lib/milk/access";
import { milkView } from "@/lib/milk/clock";
import type { FleetView } from "@/lib/milk/engine";

const noSubscribe = () => () => {};

/** The sample fleet for today. null on the server and during the first paint, then the same object all day. */
export function useMilkView(): FleetView | null {
  return useSyncExternalStore(noSubscribe, () => milkView(), () => null);
}

/** Time of day in India, as the sample clock shows it. */
export const clockLabel = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

/** Marks every Milk page: the figures are generated in the browser, not read from sensors or GPS. */
export function SampleBadge({ className }: { className?: string }) {
  return (
    <span className={`tone-info inline-flex h-[1.375rem] shrink-0 items-center rounded-full px-2.5 text-xs font-semibold ${className ?? ""}`}>Sample data</span>
  );
}

/**
 * Every Milk page: checks who may see it, builds the sample fleet in the browser and puts the
 * "Sample data" badge and note on top. Nothing is read from or saved to the server.
 */
export function MilkPage({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: (view: FleetView) => React.ReactNode;
}) {
  const me = useSession((s) => s.me);
  const view = useMilkView();
  if (!canSeeMilk(me)) {
    return <EmptyState icon={ShieldOff} title="No access" text="The Milk section is for the admin and finance logins, and for logins that work for the Milk client." />;
  }
  if (!view) {
    return (
      <div className="grid gap-4" aria-busy>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );
  }
  return (
    <div>
      <PageHeader
        eyebrow={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Milk className="size-4" aria-hidden /> Milk · sample day as at {clockLabel(view.nowMs)} IST <SampleBadge />
          </span>
        }
        title={title}
        description={description}
        actions={actions}
      />
      <p role="note" className="mb-4 rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-2">
        <b className="font-semibold">Sample data.</b> No reefer sensor, fuel card or client statement is connected yet. These figures are generated in your browser to show how the pages will work, and nothing is saved. Vehicle numbers and driver names are made up.
      </p>
      {children(view)}
    </div>
  );
}
