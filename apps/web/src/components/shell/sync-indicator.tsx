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
  let tone = "text-ink-3";
  if (s.attention > 0) {
    Icon = AlertTriangle;
    label = `${s.attention} to review`;
    tone = "tone-critical";
  } else if (s.error && !offline) {
    Icon = AlertTriangle;
    label = "Sync failed: tap for details";
    tone = "tone-critical";
  } else if (offline) {
    Icon = CloudOff;
    label = s.pending > 0 ? `Offline · ${s.pending} queued` : "Offline";
    tone = "tone-warning";
  } else if (s.syncing && !s.ready) {
    Icon = Loader2;
    label = "Downloading";
  } else if (s.pending > 0) {
    Icon = s.syncing ? Loader2 : CloudUpload;
    label = `${s.pending} to sync`;
    tone = "tone-info";
  }
  const spinning = Icon === Loader2;
  const title = s.error && !offline ? s.error : s.lastSyncAt ? `Offline copy on this device last updated ${new Date(s.lastSyncAt).toLocaleString()}` : "This device has not finished its first sync";

  return (
    <Link
      href="/sync"
      title={title}
      aria-label={`Device data: ${label}. ${title}`}
      data-testid="sync-indicator"
      data-state={s.attention > 0 || (s.error && !offline) ? "attention" : offline ? "offline" : s.pending > 0 ? "pending" : "synced"}
      className={cn("inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors hover:bg-surface-warm", tone)}
    >
      <Icon className={cn("size-4", spinning && "animate-spin")} aria-hidden />
      {/* Phones and tablets: routine states show as the icon only (the label is in aria-label and title); offline / pending / problems keep their words. */}
      <span className={cn((label === "Up to date" || label === "Downloading") && "hidden xl:inline")}>{label}</span>
    </Link>
  );
}
