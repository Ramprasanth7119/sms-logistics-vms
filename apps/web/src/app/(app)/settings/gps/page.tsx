"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GPS_PROVIDER_LABELS, GPS_PROVIDERS, type GpsAccountItem, type GpsAccountSecret, type GpsHealth, type GpsProvider } from "@vms/contracts";
import { AlertTriangle, Clock, Copy, KeyRound, Loader2, MapPin, Plus, Radio, Truck, WifiOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { SummaryStrip } from "@/components/common/kpi";
import { EmptyState, PageHeader, Panel } from "@/components/common/page";
import { CONNECTIVITY_STATUS, StatusPill } from "@/components/common/status";
import { formatWhen, timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { API_BASE, api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatInt, formatRegistration } from "@/lib/format";

const REASONS: Record<string, string> = {
  invalid_coordinates: "No satellite fix (0,0 or out of range)",
  invalid_speed: "Impossible speed reading",
  future_timestamp: "Device clock ahead",
  too_old: "Position too old",
  jump: "Position jumped (implausible movement)",
};

function copy(text: string) {
  void navigator.clipboard.writeText(text).then(() => toast.success("Copied"));
}

/** Shown once after creating an account or rotating its token. */
function SecretDialog({ secret, onClose }: { secret: GpsAccountSecret; onClose: () => void }) {
  const url = `${API_BASE}${secret.webhookPath}`;
  const example = `curl -X POST ${url} \\
  -H "content-type: application/json" -H "x-vms-token: ${secret.token}" \\
  -d '{"positions":[{"deviceId":"356938035643809","timestamp":"${new Date().toISOString()}","latitude":19.0760,"longitude":72.8777,"speedKph":42,"ignition":true}]}'`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Connection details for {secret.name}</DialogTitle>
          <DialogDescription>Copy the token now: it is shown only once. Configure the provider to send positions to the webhook with this token.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-sm">
          {[
            { label: "Webhook URL", value: url },
            { label: "Token (header X-VMS-Token)", value: secret.token },
          ].map((row) => (
            <div key={row.label}>
              <p className="mb-1 text-xs font-medium text-ink-3">{row.label}</p>
              <div className="flex items-center gap-2 rounded-md bg-surface-inset py-1.5 pr-1.5 pl-4">
                <code className="min-w-0 flex-1 truncate font-mono text-xs" data-testid={row.label.startsWith("Token") ? "gps-token" : undefined}>
                  {row.value}
                </code>
                <Button size="icon" variant="ghost" className="size-8" onClick={() => copy(row.value)} aria-label={`Copy ${row.label}`}>
                  <Copy aria-hidden />
                </Button>
              </div>
            </div>
          ))}
          {secret.provider === "generic" && (
            <div>
              <p className="mb-1 text-xs font-medium text-ink-3">Example request</p>
              <pre className="overflow-x-auto rounded-xl bg-surface-inset p-4 text-xs leading-relaxed">{example}</pre>
            </div>
          )}
          {secret.provider === "traccar" && (
            <p className="text-xs text-ink-3">
              In Traccar, set <code>forward.enable=true</code>, <code>forward.json=true</code>, <code>forward.url</code> to the webhook URL, and <code>forward.header</code> to <code>X-VMS-Token: …</code> (the token above). Devices are matched by their unique id (IMEI).
            </p>
          )}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddConnection({ onCreated, onClose }: { onCreated: (s: GpsAccountSecret) => void; onClose: () => void }) {
  const [provider, setProvider] = useState<GpsProvider>("generic");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<GpsAccountSecret>("/gps/accounts", { method: "POST", body: { provider, name } }),
    onSuccess: onCreated,
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect a GPS provider</DialogTitle>
          <DialogDescription>Positions from the provider are matched to vehicles by the device IMEI registered under Devices.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Provider">
            {(id) => (
              <NativeSelect id={id} value={provider} onChange={(e) => setProvider(e.target.value as GpsProvider)}>
                {GPS_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {GPS_PROVIDER_LABELS[p]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Name">{(id) => <TextInput id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} placeholder="Teltonika via Traccar" />}</Field>
          {error && <p className="text-sm text-status-critical">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || name.trim().length < 2}>
              {create.isPending && <Loader2 className="animate-spin" aria-hidden />} Create connection
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function GpsSettingsPage() {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const can = useCan();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<GpsAccountSecret | null>(null);
  const [now] = useState(() => Date.now());
  const health = useQuery({ queryKey: [tenant, "gps", "health"], queryFn: () => api<GpsHealth>("/gps/health"), refetchInterval: 60_000, enabled: can("tracking.read") });
  const accounts = useQuery({ queryKey: [tenant, "gps", "accounts"], queryFn: () => api<GpsAccountItem[]>("/gps/accounts"), enabled: can("device.read") });
  const refresh = () => void qc.invalidateQueries({ queryKey: [tenant, "gps"] });
  const rotate = useMutation({
    mutationFn: (id: string) => api<GpsAccountSecret>(`/gps/accounts/${id}/rotate-token`, { method: "POST" }),
    onSuccess: (s) => {
      refresh();
      setSecret(s);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const toggle = useMutation({
    mutationFn: (a: GpsAccountItem) => api<GpsAccountItem>(`/gps/accounts/${a.id}`, { method: "PATCH", body: { status: a.status === "active" ? "disabled" : "active", version: a.version } }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const h = health.data;
  const attention = h?.vehicles.filter((v) => v.connectivity !== "online" || (v.lastInvalidAt && now - Date.parse(v.lastInvalidAt) < 86_400_000)) ?? [];

  return (
    <>
      <PageHeader
        title="GPS and integrations"
        description="Connections to GPS providers and the health of every tracker."
        actions={
          can("device.manage") && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Connect provider
            </Button>
          )
        }
      />
      {h && (
        <SummaryStrip
          items={[
            { label: "Reporting", icon: Radio, tone: "good", value: h.online },
            { label: "Stale", icon: Clock, tone: "warn", value: h.stale },
            { label: "Offline", icon: WifiOff, tone: "bad", value: h.offline },
            { label: "Waiting for first position", icon: MapPin, tone: "info", value: h.awaitingFirstPosition },
            { label: "Active without GPS", icon: Truck, tone: "warn", value: h.withoutDevice },
            { label: "Bad positions (24 h)", icon: AlertTriangle, tone: "bad", value: h.invalidLast24h },
          ]}
        />
      )}
      <div className="grid gap-3 xl:grid-cols-2 xl:items-start">
        <Panel title="Provider connections" description="Each connection has its own token. Rotate it if it may have leaked.">
          {!accounts.data?.length ? (
            <EmptyState icon={Radio} title="No GPS provider connected" text="Connect a provider to receive live positions." />
          ) : (
            <ul className="divide-y divide-border">
              {accounts.data.map((a) => (
                <li key={a.id} className="py-3 first:pt-0 last:pb-0" data-testid="gps-account">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">{a.name}</p>
                      <p className="text-xs text-ink-3">
                        {GPS_PROVIDER_LABELS[a.provider]} · token …{a.tokenHint} · {formatInt(a.pointsReceived)} positions · last call {timeAgo(a.lastSeenAt)}
                      </p>
                      {a.lastError && (
                        <p className="mt-1 text-xs text-status-critical">
                          Last error {formatWhen(a.lastErrorAt)}: {a.lastError}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <StatusPill styles={CONNECTIVITY_STATUS} value={a.status === "active" ? "online" : "offline"} label={a.status === "active" ? "Active" : "Disabled"} />
                      {can("device.manage") && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => rotate.mutate(a.id)} disabled={rotate.isPending}>
                            <KeyRound aria-hidden /> New token
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => toggle.mutate(a)} disabled={toggle.isPending}>
                            {a.status === "active" ? "Disable" : "Enable"}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Trackers needing attention" description="Not reporting, or sending positions that were rejected in the last 24 hours.">
          {!attention.length ? (
            <p className="text-sm text-ink-3">All trackers are reporting normally.</p>
          ) : (
            <div className="max-h-[26.25rem] overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface-inset text-left text-xs text-ink-3">
                  <tr>
                    <th className="h-10 rounded-l-xl px-3 font-medium">Vehicle</th>
                    <th className="h-10 px-3 font-medium">Status</th>
                    <th className="h-10 px-3 font-medium">Last position</th>
                    <th className="h-10 rounded-r-xl px-3 font-medium">Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {attention.map((v) => (
                    <tr key={v.vehicleId} className="border-t border-border">
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {formatRegistration(v.registrationNumber)}
                        <span className="block text-xs text-ink-3">{v.vendorName}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusPill styles={CONNECTIVITY_STATUS} value={v.connectivity} />
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{timeAgo(v.lastAt)}</td>
                      <td className="px-3 py-2.5 text-xs text-ink-3">{v.lastInvalidReason ? (REASONS[v.lastInvalidReason] ?? v.lastInvalidReason) : v.connectivity === "never" ? "Never reported" : "Silent"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
      {adding && (
        <AddConnection
          onClose={() => setAdding(false)}
          onCreated={(s) => {
            setAdding(false);
            refresh();
            setSecret(s);
          }}
        />
      )}
      {secret && <SecretDialog secret={secret} onClose={() => setSecret(null)} />}
    </>
  );
}
