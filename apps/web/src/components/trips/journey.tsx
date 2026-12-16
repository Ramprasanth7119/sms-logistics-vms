"use client";

import type { TripJourney } from "@vms/contracts";
import { useState } from "react";
import { Check, MapPin, Phone, PhoneCall, Radio } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatWhen } from "@/components/trips/trip-ui";

/** One line for lists: "Near Dharmapuri · next Krishnagiri 45 km". Calm, no warning colours. */
export function JourneyLine({ journey, className }: { journey: TripJourney | null | undefined; className?: string }) {
  if (!journey) return null;
  return (
    <p className={cn("flex min-w-0 items-center gap-1.5 text-xs text-foreground", className)} title={journey.source === "gps" ? "From the truck's GPS" : "Worked out automatically from departure time and distance"}>
      <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden />
      <span className="truncate font-medium">{journey.headline}</span>
      {journey.nextTown && journey.nextKm !== null && (
        <span className="truncate text-muted-foreground">· next {journey.nextTown} {journey.nextKm} km</span>
      )}
    </p>
  );
}

/** "ETA 9:40 PM · plan 6:00 PM" — the plan only when the estimate differs from it. */
export function EtaText({ journey, planAt, className }: { journey: TripJourney; planAt: string | null; className?: string }) {
  return (
    <span className={cn("tabular-nums", className)}>
      ETA {formatWhen(journey.etaAt)}
      {planAt && journey.behindMinutes > 0 && <span className="text-muted-foreground"> · plan {formatWhen(planAt)}</span>}
    </span>
  );
}

/** Pickup → towns passed → now → towns ahead → drop, for the trip page. */
export function JourneyTrail({ journey, origin, destination }: { journey: TripJourney; origin: string; destination: string }) {
  const steps: { label: string; state: "done" | "now" | "todo" }[] = [
    { label: origin, state: "done" },
    ...journey.passed.map((label) => ({ label, state: "done" as const })),
    { label: journey.headline, state: "now" },
    ...journey.ahead.map((label) => ({ label, state: "todo" as const })),
    { label: destination, state: "todo" },
  ];
  return (
    <ol className="grid gap-0">
      {steps.map((s, i) => (
        <li key={`${s.label}-${i}`} className="relative flex items-center gap-3 pb-3 last:pb-0">
          {i < steps.length - 1 && <span aria-hidden className={cn("absolute top-5 left-[9px] h-[calc(100%-12px)] w-px", s.state === "done" ? "bg-primary" : "bg-border")} />}
          <span
            className={cn(
              "z-10 grid size-5 shrink-0 place-items-center rounded-full border",
              s.state === "done" && "border-primary bg-primary text-primary-foreground",
              s.state === "now" && "border-primary bg-card text-primary ring-4 ring-primary/20",
              s.state === "todo" && "border-border bg-card text-muted-foreground",
            )}
          >
            {s.state === "done" ? <Check className="size-3" aria-hidden /> : s.state === "now" ? <Radio className="size-3 animate-pulse" aria-hidden /> : null}
          </span>
          <span className={cn("text-sm", s.state === "now" ? "font-semibold" : s.state === "todo" ? "text-muted-foreground" : "")}>{s.label}</span>
          {s.state === "now" && journey.nextTown && journey.nextKm !== null && (
            <span className="text-xs text-muted-foreground">next {journey.nextTown} in {journey.nextKm} km</span>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Dial the driver straight from the screen (phones open the dialler; no typing numbers). */
export function CallDriverButton({ driver, className, label = "Call driver" }: { driver: { name: string; phone: string | null } | null | undefined; className?: string; label?: string }) {
  if (!driver?.phone) return null;
  const tel = driver.phone.replace(/[^\d+]/g, "");
  return (
    <a
      href={`tel:${tel}`}
      onClick={(e) => e.stopPropagation()}
      className={cn("inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium hover:bg-muted", className)}
      aria-label={`${label}: ${driver.name} ${driver.phone}`}
    >
      <Phone className="size-3.5 text-primary" aria-hidden />
      {label}
    </a>
  );
}

/** POC of the automatic check-in call: the system rings the driver every hour; no dispatcher typing. (Simulated, no phone line is dialled.) */
export function AutoCallNote({ name, place }: { name: string; place: string }) {
  const [now] = useState(() => Date.now());
  const hour = 3_600_000;
  const last = Math.floor(now / hour) * hour;
  const t = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return (
    <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground" title={`Auto check-in call to ${name}: confirmed ${place}`}>
      <PhoneCall className="size-3 shrink-0 text-status-good" aria-hidden />
      Auto-call {t(last)} ✓ {place} · next {t(last + hour)}
    </p>
  );
}

/** Late trips only: the automatic check-in calls placed so far (simulated for the POC). */
export function AutoCallLog({ name, place }: { name: string; place: string }) {
  const [now] = useState(() => Date.now());
  const hour = 3_600_000;
  const last = Math.floor(now / hour) * hour;
  const t = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return (
    <div className="rounded-md border border-border p-3 text-xs">
      <p className="mb-1.5 flex items-center gap-1.5 font-medium"><PhoneCall className="size-3.5 text-primary" aria-hidden /> Auto-call to {name} (running late)</p>
      <ul className="grid gap-1 text-muted-foreground">
        {[2, 1, 0].map((i) => (
          <li key={i} className="tabular-nums">{t(last - i * hour)} · answered · confirmed {place}</li>
        ))}
        <li className="tabular-nums">Next call {t(last + hour)}</li>
      </ul>
    </div>
  );
}
