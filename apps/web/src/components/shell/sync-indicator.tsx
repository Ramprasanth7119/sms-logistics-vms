"use client";

import { AlertTriangle, CloudCheck, CloudOff, CloudUpload, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSession } from "@/lib/auth/session";
import { useSyncStatus } from "@/lib/offline/engine";
import { cn } from "@/lib/utils";

/**
 * This device's offline copy (not Excel): connection and sync state, always as icon + label. Opens
 * "Offline data on this device". It says "Up to date" only after a sync has actually completed.
 */
export function SyncIndicator() {
  const s = useSyncStatus();
  const sessionOffline = useSession((x) => x.offline);
  const offline = !s.online || sessionOffline;

  let Icon = CloudCheck;
  let label = s.lastSyncAt ? "Up to date" : "Not synced yet";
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
  const title = s.lastSyncAt ? `Offline copy on this device last updated ${new Date(s.lastSyncAt).toLocaleString()}` : "This device has not finished its first sync";

  return (
    <Link
      href="/sync"
      title={title}
      aria-label={`Device data: ${label}. ${title}`}
      data-testid="sync-indicator"
      data-state={s.attention > 0 ? "attention" : offline ? "offline" : s.pending > 0 ? "pending" : "synced"}
      className={cn("inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium transition-colors hover:bg-muted", tone)}
    >
      <Icon className={cn("size-4", spinning && "animate-spin")} aria-hidden />
      {/* Phones and tablets: routine states show as the icon only (the label is in aria-label and title); offline / pending / problems keep their words. */}
      <span className={cn((label === "Up to date" || label === "Downloading") && "hidden lg:inline")}>{label}</span>
    </Link>
  );
}
