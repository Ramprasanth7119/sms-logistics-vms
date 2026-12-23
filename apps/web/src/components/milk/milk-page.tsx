"use client";

import { Milk, ShieldOff } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { EmptyState, PageHeader, Skeleton } from "@/components/common/page";
import { useSession } from "@/lib/auth/session";
import { canSeeMilk, canSeeMilkMoney } from "@/lib/milk/access";
import { milkView } from "@/lib/milk/clock";
import { readScenario, subscribe } from "@/lib/milk/decisions";
import type { FleetView } from "@/lib/milk/engine";
import { scenarioById } from "@/lib/milk/scenarios";

/**
 * The sample fleet for today and the demo scenario chosen in this browser. null on the server and
 * during the first paint, then the same object until the day or the scenario changes.
 */
export function useMilkView(): FleetView | null {
  return useSyncExternalStore(subscribe, () => milkView(new Date(), readScenario()), () => null);
}

/** Time of day in India, as the sample clock shows it. */
export const clockLabel = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

/** How much faster than real time the demo clock runs, so the vehicles visibly move. */
export const CLOCK_SPEED = 60;

/** The demo clock starts again after this long, so a screen left on does not run out of demo trips. */
const CLOCK_SPAN = 8 * 3_600_000;

/** Demo clock that starts at the view's time and runs CLOCK_SPEED times faster than real time, looping. */
export function useSampleClock(startMs: number): number {
  const [ms, setMs] = useState(startMs);
  useEffect(() => {
    const id = window.setInterval(() => setMs((m) => startMs + ((m - startMs + 2_000 * CLOCK_SPEED) % CLOCK_SPAN)), 2_000);
    return () => window.clearInterval(id);
  }, [startMs]);
  return ms;
}

/** Marks every Milk page: the figures are generated in the browser, not read from sensors or GPS. */
export function DemoBadge({ className }: { className?: string }) {
  return (
    <span className={`tone-info inline-flex h-[1.375rem] shrink-0 items-center rounded-full px-2.5 text-xs font-semibold ${className ?? ""}`}>Demo data</span>
  );
}

/**
 * Every Milk page: checks who may see it, builds the sample fleet in the browser and puts the
 * "Demo data" badge and note on top. Nothing is read from or saved to the server.
 */
export function MilkPage({
  title,
  description,
  actions,
  money,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** A page for the Tenant Admin only: freight income, cost or billing, add-on costs, the role preview. */
  money?: boolean;
  /** `money`: this login may see amounts (canSeeMilkMoney). */
  children: (view: FleetView, money: boolean) => React.ReactNode;
}) {
  const me = useSession((s) => s.me);
  const view = useMilkView();
  if (!canSeeMilk(me)) {
    return <EmptyState icon={ShieldOff} title="No access" text="The Milk section is for the admin login and for logins that work for the Milk client." />;
  }
  const seesMoney = canSeeMilkMoney(me);
  if (money && !seesMoney) {
    return <EmptyState icon={ShieldOff} title="No access" text="This page is for the admin login only." />;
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
            <Milk className="size-4" aria-hidden /> Milk · demo day as at {clockLabel(view.nowMs)} IST <DemoBadge />
          </span>
        }
        title={title}
        description={description}
        actions={actions}
      />
      <p role="note" className="mb-4 rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-2">
        <b className="font-semibold">Demo data{view.settings.scenario === "typical" ? "" : `, ${scenarioById(view.settings.scenario).name.toLowerCase()}`}.</b> No reefer sensor, fuel card or client statement is connected yet. These figures are generated in your browser to show how the pages will work. Nothing is sent to the server: what you type or mark is kept in this browser only. Vehicle numbers and driver names are made up.
      </p>
      {children(view, seesMoney)}
    </div>
  );
}
