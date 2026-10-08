"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ALERT_TYPE_LABELS, type AlertDetail, CHANNEL_LABELS, type InboxItem, type LiveStreamMessage } from "@vms/contracts";
import { AlertOctagon, AlertTriangle, Bell, BellRing, CheckCheck, CheckCircle2, CircleDashed, Clock, Info, Loader2, Mail, MessageCircle, Send, Siren, Smartphone, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, TextInput } from "@/components/common/field";
import { EmptyState, Skeleton } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, errorMessage, streamEvents } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatDateTime, formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

export const SEVERITY = {
  info: { label: "Info", icon: Info, cls: "bg-muted text-muted-foreground" },
  warning: { label: "Warning", icon: AlertTriangle, cls: "bg-status-warning/15 text-status-warning" },
  serious: { label: "Serious", icon: AlertOctagon, cls: "bg-status-serious/15 text-status-serious" },
  critical: { label: "Critical", icon: Siren, cls: "bg-status-critical/15 text-status-critical" },
};

export const ALERT_STATUS = {
  open: { label: "Open", icon: BellRing, cls: "bg-status-critical/10 text-status-critical" },
  acknowledged: { label: "Acknowledged", icon: Clock, cls: "bg-status-warning/15 text-status-warning" },
  resolved: { label: "Resolved", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
};

export const DELIVERY_STATUS = {
  queued: { label: "Queued", icon: Clock, cls: "bg-muted text-muted-foreground" },
  sending: { label: "Sending", icon: Send, cls: "bg-muted text-muted-foreground" },
  sent: { label: "Sent", icon: Send, cls: "bg-primary/10 text-primary" },
  delivered: { label: "Delivered", icon: CheckCircle2, cls: "bg-status-good/12 text-status-good" },
  read: { label: "Read", icon: CheckCheck, cls: "bg-status-good/12 text-status-good" },
  retrying: { label: "Retrying", icon: Loader2, cls: "bg-status-warning/15 text-status-warning" },
  failed: { label: "Failed", icon: XCircle, cls: "bg-status-critical/12 text-status-critical" },
  skipped: { label: "Not sent", icon: CircleDashed, cls: "bg-muted text-muted-foreground" },
};

export const CHANNEL_ICON = { in_app: Bell, email: Mail, telegram: Send, whatsapp: MessageCircle, sms: Smartphone } as const;

export function SeverityDot({ severity, className }: { severity: string; className?: string }) {
  const tone = { info: "bg-muted-foreground", warning: "bg-status-warning", serious: "bg-status-serious", critical: "bg-status-critical" }[severity] ?? "bg-muted-foreground";
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", tone, className)} aria-hidden />;
}

export function useInvalidateAlerts() {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "alerts"] });
    void qc.invalidateQueries({ queryKey: [tenant, "inbox"] });
  };
}

/**
 * The signed-in user's notifications and alert changes, live. New in-app notifications refresh
 * the bell; serious and critical ones also pop up.
 */
export function useAlertStream() {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const router = useRouter();
  const signedIn = useSession((s) => !!s.me?.tenant);
  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    let stopped = false;
    let attempt = 0;
    // A scan can raise dozens of alerts at once: refresh at most every few seconds, and pop up
    // only critical alerts (a few at a time), so a burst does not flood the browser or the API.
    const pending = new Set<"inbox" | "alerts">();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let lastToastAt = 0;
    const schedule = (key: "inbox" | "alerts") => {
      pending.add(key);
      flushTimer ??= setTimeout(() => {
        flushTimer = null;
        for (const k of pending) void qc.invalidateQueries({ queryKey: [tenant, k] });
        pending.clear();
      }, 3000);
    };
    const onEvent = (_type: string, data: unknown) => {
      const m = data as LiveStreamMessage | { type: "ping" };
      if (m.type === "notification") {
        // The message carries what the bell shows: add it in place instead of refetching.
        qc.setQueryData<{ items: InboxItem[]; unread: number }>([tenant, "inbox"], (old) =>
          old && !old.items.some((i) => i.id === m.id)
            ? { unread: old.unread + 1, items: [{ id: m.id, alertId: m.alertId, title: m.title, body: "", severity: m.severity as InboxItem["severity"], read: false, createdAt: new Date().toISOString() }, ...old.items].slice(0, 15) }
            : old,
        );
        schedule("alerts");
        if (m.severity === "critical" && Date.now() - lastToastAt > 10_000) {
          lastToastAt = Date.now();
          toast.warning(m.title, { action: m.alertId ? { label: "Open", onClick: () => router.push(`/alerts/?id=${m.alertId}`) } : undefined });
        }
      } else if (m.type === "alert") {
        schedule("alerts");
      }
    };
    const run = async () => {
      while (!stopped) {
        try {
          await streamEvents("/notifications/stream", onEvent, controller.signal);
          attempt = 0;
        } catch {
          if (stopped) return;
        }
        attempt += 1;
        await new Promise((r) => setTimeout(r, Math.min(60_000, 2000 * 2 ** attempt) * (0.5 + Math.random())));
      }
    };
    void run();
    return () => {
      stopped = true;
      controller.abort();
      if (flushTimer) clearTimeout(flushTimer);
    };
  }, [tenant, signedIn, qc, router]);
}

/** Bell in the top bar: unread count and the latest notifications. */
export function NotificationBell() {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const router = useRouter();
  const signedIn = useSession((s) => !!s.me?.tenant);
  const [open, setOpen] = useState(false);
  useAlertStream();
  const inbox = useQuery({
    queryKey: [tenant, "inbox"],
    queryFn: () => api<{ items: InboxItem[]; unread: number }>("/notifications/inbox", { query: { limit: 15 } }),
    enabled: signedIn,
    refetchInterval: 120_000,
  });
  const read = useMutation({
    mutationFn: (body: { ids?: string[]; all?: boolean }) => api<{ unread: number }>("/notifications/inbox/read", { method: "POST", body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [tenant, "inbox"] }),
  });
  if (!signedIn) return null;
  const unread = inbox.data?.unread ?? 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon" className="relative size-9" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} title="Notifications" data-testid="notification-bell">
            {unread ? <BellRing className="size-[18px]" aria-hidden /> : <Bell className="size-[18px]" aria-hidden />}
            {unread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-status-critical px-1 text-[10px] leading-4 font-semibold text-white tabular-nums">{unread > 99 ? "99+" : unread}</span>
            )}
          </Button>
        }
      />
      <PopoverContent align="end" className="w-[min(92vw,380px)] gap-0 p-0">
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <p className="text-sm font-semibold">Notifications</p>
          {unread > 0 && (
            <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => read.mutate({ all: true })}>
              Mark all read
            </button>
          )}
        </div>
        {inbox.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : !inbox.data?.items.length ? (
          <EmptyState icon={Bell} title="All quiet" text="Alerts for you appear here." />
        ) : (
          <ul className="max-h-[420px] divide-y divide-border overflow-auto" data-testid="notification-list">
            {inbox.data.items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  className={cn("flex w-full gap-3 px-4 py-2.5 text-left hover:bg-muted/60", !n.read && "bg-primary/[0.04]")}
                  onClick={() => {
                    if (!n.read) read.mutate({ ids: [n.id] });
                    setOpen(false);
                    if (n.alertId) router.push(`/alerts/?id=${n.alertId}`);
                  }}
                >
                  <SeverityDot severity={n.severity} className="mt-1.5" />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-sm", !n.read && "font-semibold")}>{n.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{n.body}</span>
                    <span className="text-[11px] text-muted-foreground">{timeAgo(n.createdAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Link href="/alerts/" className="border-t border-border px-4 py-2.5 text-center text-sm font-medium text-primary hover:bg-muted/60" onClick={() => setOpen(false)}>
          All alerts
        </Link>
      </PopoverContent>
    </Popover>
  );
}

/** Alert details: what, where, the lifecycle, and every message sent for it. */
export function AlertSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const tenant = useTenantKey();
  const can = useCan();
  const invalidate = useInvalidateAlerts();
  const tz = useSession((s) => s.me?.tenant?.timezone);
  const [note, setNote] = useState("");
  const q = useQuery({ queryKey: [tenant, "alerts", "detail", id], queryFn: () => api<AlertDetail>(`/alerts/${id}`) });
  const act = useMutation({
    mutationFn: (action: "acknowledge" | "resolve") => api<AlertDetail>(`/alerts/${id}/${action}`, { method: "POST", body: { version: q.data!.version, note: note.trim() || undefined } }),
    onSuccess: (a) => {
      invalidate();
      setNote("");
      toast.success(a.status === "resolved" ? "Alert resolved" : "Alert acknowledged");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const a = q.data;
  const steps = a
    ? [
        { label: "Detected", at: a.firstDetectedAt, by: a.occurrences > 1 ? `${a.occurrences} times, last ${timeAgo(a.lastDetectedAt)}` : null },
        ...(a.escalatedAt ? [{ label: "Escalated", at: a.escalatedAt, by: null }] : []),
        ...(a.acknowledgedAt ? [{ label: "Acknowledged", at: a.acknowledgedAt, by: a.acknowledgedBy }] : []),
        ...(a.resolvedAt ? [{ label: "Resolved", at: a.resolvedAt, by: a.resolvedBy }] : []),
      ]
    : [];
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg" data-testid="alert-sheet">
        {!a ? (
          <Skeleton className="m-6 h-64" />
        ) : (
          <>
            <SheetHeader className="border-b border-border p-5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill styles={SEVERITY} value={a.severity} />
                <StatusPill styles={ALERT_STATUS} value={a.status} />
                <span className="text-xs text-muted-foreground">{ALERT_TYPE_LABELS[a.type]}</span>
              </div>
              <SheetTitle className="text-lg leading-snug">{a.title}</SheetTitle>
              <SheetDescription>{a.message}</SheetDescription>
            </SheetHeader>
            <div className="grid gap-5 p-5 text-sm">
              <dl className="grid grid-cols-2 gap-3">
                {a.vehicle && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Vehicle</dt>
                    <dd>
                      <Link className="font-medium hover:underline" href={`/vehicles/view?id=${a.vehicle.id}&tab=alerts`}>
                        {formatRegistration(a.vehicle.registrationNumber)}
                      </Link>
                    </dd>
                  </div>
                )}
                {a.vendor && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Vendor</dt>
                    <dd>{a.vendor.name}</dd>
                  </div>
                )}
                {a.trip && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Trip</dt>
                    <dd>
                      <Link className="font-medium hover:underline" href={`/trips/view?id=${a.trip.id}`}>
                        {a.trip.code}
                      </Link>
                    </dd>
                  </div>
                )}
                {a.driver && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Driver</dt>
                    <dd>{a.driver.name}</dd>
                  </div>
                )}
                {a.rule && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Rule</dt>
                    <dd>{a.rule.name}</dd>
                  </div>
                )}
                {a.latitude !== null && a.longitude !== null && (
                  <div>
                    <dt className="text-xs text-muted-foreground">Location</dt>
                    <dd>
                      <a className="hover:underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${a.latitude}&mlon=${a.longitude}#map=14/${a.latitude}/${a.longitude}`}>
                        {a.latitude.toFixed(4)}, {a.longitude.toFixed(4)}
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
              <section>
                <h3 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">Timeline</h3>
                <ol className="grid gap-2 border-l border-border pl-4">
                  {steps.map((s) => (
                    <li key={s.label} className="relative">
                      <span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-card bg-primary" aria-hidden />
                      <span className="font-medium">{s.label}</span> <span className="text-muted-foreground">{formatDateTime(s.at, tz)}</span>
                      {s.by && <span className="block text-xs text-muted-foreground">{s.by}</span>}
                    </li>
                  ))}
                </ol>
                {a.resolution && <p className="mt-2 rounded-lg bg-muted/60 px-3 py-2 text-sm">{a.resolution}</p>}
              </section>
              {a.status !== "resolved" && can("alert.acknowledge") && (
                <section className="grid gap-2">
                  <Field label="Note (optional)">{(fid) => <TextInput id={fid} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Called the driver" />}</Field>
                  <div className="flex gap-2">
                    {a.status === "open" && (
                      <Button variant="outline" onClick={() => act.mutate("acknowledge")} disabled={act.isPending}>
                        Acknowledge
                      </Button>
                    )}
                    <Button onClick={() => act.mutate("resolve")} disabled={act.isPending}>
                      Resolve
                    </Button>
                  </div>
                </section>
              )}
              <section>
                <h3 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">Notifications ({a.deliveries.length})</h3>
                {a.deliveries.length ? (
                  <ul className="divide-y divide-border rounded-lg border border-border" data-testid="alert-deliveries">
                    {a.deliveries.map((d) => {
                      const Icon = CHANNEL_ICON[d.channel];
                      return (
                        <li key={d.id} className="flex items-center gap-3 px-3 py-2">
                          <Icon className="size-4 shrink-0 text-muted-foreground" aria-label={CHANNEL_LABELS[d.channel]} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{d.recipient}</span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {CHANNEL_LABELS[d.channel]}
                              {d.kind !== "alert" && ` · ${d.kind}`}
                              {d.attempts > 1 && ` · ${d.attempts} attempts`}
                              {d.error && ` · ${d.error}`}
                            </span>
                          </span>
                          <StatusPill styles={DELIVERY_STATUS} value={d.status} />
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-muted-foreground">Nobody was notified (the rule has no recipients).</p>
                )}
              </section>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
