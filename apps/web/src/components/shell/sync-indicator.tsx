"use client";

import { AlertTriangle, CloudCheck, CloudOff, CloudUpload, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSession } from "@/lib/auth/session";
import { useSyncStatus } from "@/lib/offline/engine";
import { cn } from "@/lib/utils";

/** Connection and sync state, always as icon + label. Opens the Sync Center. */
export function SyncIndicator() {
  const s = useSyncStatus();
  const sessionOffline = useSession((x) => x.offline);
  const offline = !s.online || sessionOffline;

  let Icon = CloudCheck;
  let label = "Synced";
  let tone = "text-muted-foreground";
  if (s.attention > 0) {
    Icon = AlertTriangle;
    label = `${s.attention} to review`;
    tone = "bg-status-critical/12 text-status-critical";
  } else if (offline) {
    Icon = CloudOff;
    label = s.pending > 0 ? `Offline · ${s.pending} queued` : "Offline";
    tone = "bg-status-warning/15 text-status-warning";
  } else if (s.syncing && !s.ready) {
    Icon = Loader2;
    label = "Downloading";
  } else if (s.pending > 0) {
    Icon = s.syncing ? Loader2 : CloudUpload;
    label = `${s.pending} to sync`;
    tone = "bg-[var(--series-1)]/12 text-[var(--series-1)]";
  }
  const spinning = Icon === Loader2;
  const title = s.lastSyncAt ? `Last synced ${new Date(s.lastSyncAt).toLocaleString()}` : "Not synced yet";

  return (
    <Link
      href="/sync"
      title={title}
      aria-label={`Sync: ${label}. ${title}`}
      data-testid="sync-indicator"
      data-state={s.attention > 0 ? "attention" : offline ? "offline" : s.pending > 0 ? "pending" : "synced"}
      className={cn("inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium transition-colors hover:bg-muted", tone)}
    >
      <Icon className={cn("size-4", spinning && "animate-spin")} aria-hidden />
      {/* Phones and tablets: routine states show as the icon only (the label is in aria-label and title); offline / pending / problems keep their words. */}
      <span className={cn((label === "Synced" || label === "Downloading") && "hidden lg:inline")}>{label}</span>
    </Link>
  );
}
