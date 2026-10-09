"use client";

import type { SyncEntity } from "@vms/contracts";
import { liveQuery } from "dexie";
import { AlertTriangle, CheckCircle2, Clock, CloudCog, CloudOff, CloudUpload, Database, Loader2, RefreshCw, Wifi, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel } from "@/components/common/page";
import { StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth/session";
import { formatInt } from "@/lib/format";
import type { OutboxItem } from "@/lib/offline/db";
import { getSyncEngine, useSyncStatus } from "@/lib/offline/engine";
import { ENTITY_LABELS } from "@/lib/offline/model";

const ITEM_STATUS = {
  pending: { label: "Waiting to send", icon: CloudUpload, cls: "bg-[var(--series-1)]/12 text-[var(--series-1)]" },
  held: { label: "Waiting on an earlier change", icon: Clock, cls: "bg-muted text-muted-foreground" },
  conflict: { label: "Conflict", icon: AlertTriangle, cls: "bg-status-warning/15 text-status-warning" },
  rejected: { label: "Not accepted", icon: XCircle, cls: "bg-status-critical/12 text-status-critical" },
};

/** Subscribe to an IndexedDB query; re-runs when the data changes (in any tab). */
function useLive<T>(query: () => Promise<T>, deps: unknown[]): T | undefined {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    const sub = liveQuery(query).subscribe({ next: setValue, error: () => setValue(undefined) });
    return () => sub.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}

const PLURALS: Record<SyncEntity, string> = {
  vehicle: "Vehicles",
  driver: "Drivers",
  document: "Documents",
  vendor: "Vendors",
  branch: "Branches",
  customer: "Customers",
  supplier: "Suppliers",
  device: "Devices",
  trip: "Trips",
  fuel: "Fuel fills",
};

const HIDDEN_FIELDS = new Set(["version", "documentId", "fileName", "fileId"]);

function show(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** "registrationNumber" → "Registration number". */
function fieldLabel(key: string): string {
  const words = key.replace(/Id$/, "").replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The server value for a field the device sends as an id (vendorId ↔ vendor: { id, name }). */
function serverValue(server: Record<string, unknown>, key: string): unknown {
  if (key.endsWith("Id") && !(key in server)) return (server[key.slice(0, -2)] as { id?: string } | null | undefined)?.id ?? null;
  return server[key];
}

/** Names instead of ids where the server record has them. */
function display(server: Record<string, unknown>, key: string, value: unknown): string {
  if (key.endsWith("Id")) {
    const ref = server[key.slice(0, -2)] as { id?: string; name?: string } | null | undefined;
    if (ref && ref.id === value && ref.name) return ref.name;
  }
  return show(value);
}

/** The fields this change sets that differ from what the server has now. */
function ConflictFields({ item }: { item: OutboxItem }) {
  const server = (item.serverRecord ?? {}) as Record<string, unknown>;
  const rows = Object.entries(item.payload).filter(([k, v]) => !HIDDEN_FIELDS.has(k) && show(v) !== show(serverValue(server, k)));
  if (!rows.length) return null;
  return (
    <table className="mt-3 w-full text-xs">
      <thead className="text-muted-foreground">
        <tr>
          <th className="py-1 pr-3 text-left font-medium">Field</th>
          <th className="py-1 pr-3 text-left font-medium">Your change</th>
          <th className="py-1 text-left font-medium">On the server now</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k} className="border-t border-border">
            <td className="py-1.5 pr-3 font-medium">{fieldLabel(k)}</td>
            <td className="py-1.5 pr-3">{display(server, k, v)}</td>
            <td className="py-1.5">{display(server, k, serverValue(server, k))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ChangeRow({ item, held }: { item: OutboxItem; held: boolean }) {
  const engine = getSyncEngine();
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const status = item.status === "pending" && held ? "held" : item.status;
  const serverVersion = (item.serverRecord as { version?: number; current?: boolean } | undefined)?.version;
  const replaced = (item.serverRecord as { current?: boolean } | undefined)?.current === false;
  const canKeepMine = item.status === "conflict" && serverVersion !== undefined && typeof item.payload.version === "number" && !replaced;
  const backingOff = item.status === "pending" && item.attempts > 0;

  return (
    <li className="py-4 first:pt-0 last:pb-0" data-testid="sync-change" data-status={status}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{item.label}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {new Date(item.occurredAt).toLocaleString()} · {ENTITY_LABELS[item.entity]}
            {item.attempts > 0 && ` · ${item.attempts} attempt${item.attempts > 1 ? "s" : ""}`}
          </p>
        </div>
        <StatusPill styles={ITEM_STATUS} value={status} />
      </div>
      {item.problem && item.status !== "pending" && (
        <p className="mt-2 text-sm text-muted-foreground">
          {replaced
            ? "Someone renewed this document while you were offline."
            : item.problem.code === "version_conflict"
              ? "Someone else changed this record before your change reached the server. Compare and choose which to keep."
              : (item.problem.detail ?? item.problem.title)}
        </p>
      )}
      {item.status === "conflict" && <ConflictFields item={item} />}
      {engine && (item.status !== "pending" || backingOff) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canKeepMine && (
            <Button size="sm" disabled={busy} onClick={act(() => engine.keepMine(item.seq!))}>
              Keep my change
            </Button>
          )}
          {item.status === "rejected" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={act(() => engine.retry(item.seq!))}>
              Try again
            </Button>
          )}
          {backingOff && (
            <Button size="sm" variant="outline" disabled={busy} onClick={act(() => engine.retry(item.seq!))}>
              Retry now
            </Button>
          )}
          {item.status !== "pending" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={act(() => engine.discard(item.seq!))}>
              {item.status === "conflict" ? "Use the server version" : "Discard my change"}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export default function SyncCenterPage() {
  const status = useSyncStatus();
  const sessionOffline = useSession((s) => s.offline);
  const engine = getSyncEngine();
  const name = engine?.db.name;
  const items = useLive(async () => (engine ? engine.db.outbox.orderBy("seq").toArray() : []), [name]);
  const counts = useLive(async () => {
    if (!engine) return [] as [SyncEntity, number][];
    const keys = await engine.db.records.toCollection().primaryKeys();
    const by = new Map<SyncEntity, number>();
    for (const [entity] of keys) by.set(entity, (by.get(entity) ?? 0) + 1);
    return [...by.entries()].sort((a, b) => b[1] - a[1]);
  }, [name]);

  const online = status.online && !sessionOffline;
  const blockedChains = new Set((items ?? []).filter((i) => i.status !== "pending").map((i) => i.chainKey));
  const seen = new Set<string>();
  const rows = (items ?? []).map((item) => {
    const held = blockedChains.has(item.chainKey) || seen.has(item.chainKey);
    seen.add(item.chainKey);
    return { item, held: item.status === "pending" && held };
  });

  return (
    <div>
      <PageHeader
        title="Offline data on this device"
        description="Data kept on this device for offline work, and changes waiting to reach the server."
        actions={
          <Button onClick={() => engine?.schedule(0)} disabled={!engine || status.syncing}>
            {status.syncing ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
            Sync now
          </Button>
        }
      />
      <SummaryStrip
        items={[
          { label: "Connection", value: online ? "Online" : "Offline", icon: online ? Wifi : CloudOff, tone: online ? "emerald" : "amber" },
          { label: "Last synced", value: status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleTimeString() : "Never", icon: CheckCircle2, tone: "blue" },
          { label: "Waiting to send", value: formatInt(status.pending), icon: CloudUpload, tone: "violet" },
          { label: "Need your review", value: formatInt(status.attention), icon: AlertTriangle, tone: status.attention ? "red" : "slate" },
        ]}
      />
      {status.error && (
        <p className="mb-4 rounded-lg border border-status-critical/30 bg-status-critical/8 px-4 py-3 text-sm text-status-critical" role="alert">
          {status.error}
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
        <Panel title="Changes made on this device" description="Sent in order. A change that conflicts with someone else's edit waits for you to decide.">
          {!engine ? (
            <EmptyState icon={CloudCog} title="Offline mode is not available" text="This browser does not allow storing data for offline use." />
          ) : rows.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="Everything is synced" text="Changes you make without a connection appear here until the server accepts them." />
          ) : (
            <ul className="divide-y divide-border">
              {rows.map(({ item, held }) => (
                <ChangeRow key={item.seq} item={item} held={held} />
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="On this device" description={status.ready ? "Available without a connection." : "Downloading for offline use…"}>
          {counts?.length ? (
            <ul className="space-y-2 text-sm">
              {counts.map(([entity, n]) => (
                <li key={entity} className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-muted-foreground">
                    <Database className="size-4" aria-hidden />
                    {PLURALS[entity]}
                  </span>
                  <span className="font-medium tabular-nums">{formatInt(n)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No data yet.</p>
          )}
          <p className="mt-4 text-xs text-muted-foreground">Signing out removes all data from this device.</p>
        </Panel>
      </div>
    </div>
  );
}
