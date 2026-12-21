"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GEOFENCE_KIND_LABELS, GEOFENCE_KINDS, type GeofenceEventItem, type GeofenceItem, type Page } from "@vms/contracts";
import { Circle, Hexagon, Loader2, MapPinned, Plus, Search, Trash2, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { DataTable, EmptyState, PageHeader, Panel } from "@/components/common/page";
import { GeofencesLayer } from "@/components/map/layers";
import { ensureLayer, ensureSource, MapView, useMapEffect, useMapState } from "@/components/map/map-view";
import { formatDuration, formatWhen } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { boundsOf, circleRing, token } from "@/lib/map";
import { cn } from "@/lib/utils";

type Draft = { shape: "circle"; center: { lat: number; lng: number } | null; radiusM: number } | { shape: "polygon"; points: [number, number][] };

const EVENT_LABELS: Record<GeofenceEventItem["type"], string> = { enter: "Entered", exit: "Left", dwell: "Stayed long", unauthorized_entry: "Unauthorized entry" };

/** The shape being drawn: clicks on the map set the centre or add vertices. */
function DraftLayer({ draft, onClick }: { draft: Draft | null; onClick: (lng: number, lat: number) => void }) {
  const { map } = useMapState();
  useEffect(() => {
    if (!map || !draft) return;
    const click = (e: { lngLat: { lng: number; lat: number } }) => onClick(e.lngLat.lng, e.lngLat.lat);
    map.on("click", click);
    map.getCanvas().style.cursor = "crosshair";
    return () => {
      map.off("click", click);
      map.getCanvas().style.cursor = "";
    };
  }, [map, draft, onClick]);
  useMapEffect(
    (map) => {
      const ring =
        draft?.shape === "circle" && draft.center ? circleRing(draft.center, draft.radiusM) : draft?.shape === "polygon" && draft.points.length >= 3 ? [...draft.points, draft.points[0]!] : null;
      const vertices = draft?.shape === "polygon" ? draft.points : draft?.shape === "circle" && draft.center ? [[draft.center.lng, draft.center.lat] as [number, number]] : [];
      ensureSource(map, "draft", {
        type: "FeatureCollection",
        features: [
          ...(ring ? [{ type: "Feature" as const, geometry: { type: "Polygon" as const, coordinates: [ring] }, properties: {} }] : []),
          ...(draft?.shape === "polygon" && draft.points.length === 2 ? [{ type: "Feature" as const, geometry: { type: "LineString" as const, coordinates: draft.points }, properties: {} }] : []),
          ...vertices.map((p) => ({ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: p }, properties: {} })),
        ],
      });
      const color = token("--series-2");
      ensureLayer(map, { id: "draft-fill", type: "fill", source: "draft", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": color, "fill-opacity": 0.2 } });
      ensureLayer(map, { id: "draft-line", type: "line", source: "draft", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": color, "line-width": 2, "line-dasharray": [2, 1] } });
      ensureLayer(map, { id: "draft-points", type: "circle", source: "draft", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 5, "circle-color": color, "circle-stroke-width": 2, "circle-stroke-color": token("--card", "#fff") } });
    },
    [draft],
  );
  return null;
}

function FitOnce({ items }: { items: GeofenceItem[] }) {
  const [done, setDone] = useState(false);
  useMapEffect(
    (map) => {
      if (done || !items.length) return;
      const b = boundsOf(items.map((g) => g.center));
      if (b) map.fitBounds(b, { padding: 60, maxZoom: 12, duration: 0 });
      setDone(true);
    },
    [items.length],
  );
  return null;
}

function FlyTo({ target }: { target: GeofenceItem | null }) {
  useMapEffect(
    (map) => {
      if (target) map.easeTo({ center: [target.center.lng, target.center.lat], zoom: Math.max(map.getZoom(), 13), duration: 700 });
    },
    [target?.id],
  );
  return null;
}

function GeofenceEditor({ existing, draft, setDraft, onDone }: { existing: GeofenceItem | null; draft: Draft | null; setDraft: (d: Draft | null) => void; onDone: (id?: string) => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const scope = useSession((s) => s.me?.membership?.scopeType);
  const vendors = useVendorOptions();
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState<string>(existing?.kind ?? "depot");
  const [vendorId, setVendorId] = useState(existing?.vendor?.id ?? "");
  const [dwell, setDwell] = useState(existing?.dwellMinutes?.toString() ?? "");
  const [restricted, setRestricted] = useState(existing?.restricted ?? false);
  const [status, setStatus] = useState(existing?.status ?? "active");
  const [error, setError] = useState<string | null>(null);
  const invalidate = () => void qc.invalidateQueries({ queryKey: [tenant, "geofences"] });

  const save = useMutation({
    mutationFn: () => {
      const geometry =
        draft?.shape === "circle" ? { shape: "circle", center: draft.center, radiusM: draft.radiusM, polygon: null } : draft?.shape === "polygon" ? { shape: "polygon", polygon: draft.points, radiusM: null } : {};
      const body = {
        name,
        kind,
        dwellMinutes: dwell ? Number(dwell) : null,
        restricted: restricted || kind === "restricted",
        ...(scope === "tenant" ? { vendorId: vendorId || null } : {}),
        ...geometry,
      };
      return existing
        ? api<GeofenceItem>(`/geofences/${existing.id}`, { method: "PATCH", body: { ...body, status, version: existing.version } })
        : api<GeofenceItem>("/geofences", { method: "POST", body });
    },
    onSuccess: (saved) => {
      invalidate();
      toast.success(existing ? "Geofence updated" : "Geofence created");
      setDraft(null);
      onDone(saved.id);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/geofences/${existing!.id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate();
      toast.success("Geofence deleted");
      onDone();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const ready = !draft || (draft.shape === "circle" ? !!draft.center : draft.points.length >= 3);
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        save.mutate();
      }}
    >
      <div className="vms-seg w-fit" role="group" aria-label="Shape">
        {(["circle", "polygon"] as const).map((shape) => (
          <button
            key={shape}
            type="button"
            aria-pressed={draft?.shape === shape}
            onClick={() => setDraft(shape === "circle" ? { shape, center: existing?.shape === "circle" ? existing.center : null, radiusM: existing?.radiusM ?? 500 } : { shape, points: [] })}
          >
            {shape === "circle" ? <Circle aria-hidden /> : <Hexagon aria-hidden />}
            {existing ? `Redraw as ${shape}` : shape === "circle" ? "Circle" : "Polygon"}
          </button>
        ))}
      </div>
      {draft && (
        <p className="rounded-xl bg-surface-inset px-4 py-3 text-[0.8125rem] text-ink-2" data-testid="draw-hint">
          {draft.shape === "circle" ? (draft.center ? "Click the map to move the centre." : "Click the map to place the centre.") : `Click the map to add corners (${draft.points.length} so far, at least 3).`}
        </p>
      )}
      {draft?.shape === "circle" && (
        <Field label={`Radius: ${draft.radiusM} m`}>
          {(id) => <input id={id} type="range" min={50} max={5000} step={50} value={draft.radiusM} onChange={(e) => setDraft({ ...draft, radiusM: Number(e.target.value) })} className="accent-[var(--brand)]" />}
        </Field>
      )}
      {draft?.shape === "polygon" && draft.points.length > 0 && (
        <Button type="button" size="sm" variant="ghost" onClick={() => setDraft({ ...draft, points: draft.points.slice(0, -1) })}>
          <Undo2 aria-hidden /> Remove last corner
        </Button>
      )}
      <Field label="Name">{(id, d) => <TextInput id={id} aria-describedby={d} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} />}</Field>
      <Field label="Type">
        {(id) => (
          <NativeSelect id={id} value={kind} onChange={(e) => setKind(e.target.value)}>
            {GEOFENCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {GEOFENCE_KIND_LABELS[k]}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      {scope === "tenant" && (
        <Field label="Applies to (truck owner)">
          {(id) => (
            <NativeSelect id={id} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">All truck owners</option>
              {vendors.data?.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} only
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      )}
      <Field label="Dwell alert (minutes)" hint="Record a dwell event after this long inside. Optional.">
        {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="numeric" value={dwell} onChange={(e) => setDwell(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={restricted || kind === "restricted"} disabled={kind === "restricted"} onChange={(e) => setRestricted(e.target.checked)} className="size-4 accent-[var(--brand)]" />
        Entering is not allowed (flag every entry)
      </label>
      {existing && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={status === "active"} onChange={(e) => setStatus(e.target.checked ? "active" : "inactive")} className="size-4 accent-[var(--brand)]" />
          Active
        </label>
      )}
      {error && (
        <p className="text-sm text-status-critical" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending || !ready || (!existing && !draft)}>
          {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
          {existing ? "Save" : "Create geofence"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setDraft(null);
            onDone(existing?.id);
          }}
        >
          Cancel
        </Button>
        {existing && (
          <Button type="button" variant="ghost" className="ml-auto text-status-critical" disabled={remove.isPending} onClick={() => remove.mutate()}>
            <Trash2 aria-hidden /> Delete
          </Button>
        )}
      </div>
    </form>
  );
}

export default function GeofencesPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<"new" | "edit" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  const list = useQuery({ queryKey: [tenant, "geofences", "all"], queryFn: () => api<Page<GeofenceItem>>("/geofences", { query: { limit: 500 } }) });
  const events = useQuery({
    queryKey: [tenant, "geofences", "events", selectedId],
    queryFn: () => api<Page<GeofenceEventItem>>("/geofence-events", { query: { geofenceId: selectedId ?? undefined, limit: 25 } }),
    refetchInterval: 60_000,
  });
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const shown = items.filter((g) => !search || g.name.toLowerCase().includes(search.toLowerCase()));
  const selected = items.find((g) => g.id === selectedId) ?? null;

  const onMapClick = (lng: number, lat: number) =>
    setDraft((d) => (!d ? d : d.shape === "circle" ? { ...d, center: { lat, lng } } : { ...d, points: [...d.points, [Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6]] }));

  return (
    <>
      <PageHeader
        title="Geofences"
        description="Depots, customer sites and zones. Entries, exits and long stays are recorded from GPS."
        actions={
          can("geofence.manage") &&
          !editing && (
            <Button
              onClick={() => {
                setSelectedId(null);
                setEditing("new");
                setDraft({ shape: "circle", center: null, radiusM: 500 });
              }}
            >
              <Plus aria-hidden /> New geofence
            </Button>
          )
        }
      />
      <div className="grid gap-3 xl:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          {editing ? (
            <Panel title={editing === "new" ? "New geofence" : `Edit ${selected?.name ?? ""}`}>
              <GeofenceEditor
                key={editing === "new" ? "new" : selectedId}
                existing={editing === "edit" ? selected : null}
                draft={draft}
                setDraft={setDraft}
                onDone={(id) => {
                  setEditing(null);
                  if (id) setSelectedId(id);
                }}
              />
            </Panel>
          ) : (
            <section className="vms-card overflow-hidden">
              <div className="p-4 pb-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
                  <TextInput aria-label="Search geofences" placeholder="Search" className="h-10 rounded-full border-transparent bg-surface-warm pl-10 hover:border-transparent" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
              </div>
              <ul className="max-h-[32.5rem] overflow-y-auto px-2 pb-2">
                {shown.length === 0 && <EmptyState icon={MapPinned} title="No geofences" text="Draw depots, customer sites and restricted zones on the map." />}
                {shown.map((g) => (
                  <li key={g.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(g.id)}
                      aria-pressed={g.id === selectedId}
                      className={cn("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-[120ms] hover:bg-surface-inset", g.id === selectedId && "bg-surface-inset ring-1 ring-foreground/80")}
                    >
                      <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", g.restricted ? "tone-critical" : "tone-info")}>
                        {g.shape === "circle" ? <Circle className="size-4" aria-hidden /> : <Hexagon className="size-4" aria-hidden />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-semibold">{g.name}</span>
                        <span className="block break-words text-[0.8125rem] text-ink-3">
                          {GEOFENCE_KIND_LABELS[g.kind]} · {g.vendor?.name ?? "All truck owners"}
                          {g.status === "inactive" && " · inactive"}
                        </span>
                      </span>
                      {g.vehiclesInside > 0 && <span className="num inline-flex h-[1.375rem] shrink-0 items-center rounded-full bg-surface-warm px-2.5 text-xs font-semibold text-ink-2">{g.vehiclesInside} inside</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {selected && can("geofence.manage") && (
                <div className="border-t border-border px-4 py-3">
                  <Button size="sm" variant="outline" onClick={() => setEditing("edit")}>
                    Edit {selected.name}
                  </Button>
                </div>
              )}
            </section>
          )}
        </div>
        <div className="grid gap-3">
          <section className="vms-card overflow-hidden p-2">
            <MapView className="h-[32.5rem]" basemapSwitch>
              <GeofencesLayer geofences={items} highlightId={selectedId} onSelect={editing ? undefined : setSelectedId} />
              <DraftLayer draft={draft} onClick={onMapClick} />
              <FitOnce items={items} />
              <FlyTo target={editing ? null : selected} />
            </MapView>
          </section>
          <Panel title={selected ? `Recent events · ${selected.name}` : "Recent events"} description="From GPS positions: entries, exits, long stays and entries into restricted zones.">
            {events.data?.items.length ? (
              <div className="-mx-5 sm:-mx-6">
                <DataTable
                  head={
                    <>
                      <th className="py-2.5 pr-3 pl-5 font-medium sm:pl-6">Time</th>
                      <th className="py-2.5 pr-3 font-medium">Vehicle</th>
                      <th className="py-2.5 pr-3 font-medium">Event</th>
                      <th className="py-2.5 pr-3 font-medium">Geofence</th>
                      <th className="py-2.5 pr-5 font-medium sm:pr-6">Time inside</th>
                    </>
                  }
                >
                  {events.data.items.map((e) => (
                    <tr key={e.id}>
                      <td className="num py-2.5 pr-3 pl-5 whitespace-nowrap sm:pl-6">{formatWhen(e.at)}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">{formatRegistration(e.vehicle.registrationNumber)}</td>
                      <td className={cn("py-2.5 pr-3", e.type === "unauthorized_entry" && "font-medium text-status-critical")}>{EVENT_LABELS[e.type]}</td>
                      <td className="py-2.5 pr-3">{e.geofence.name}</td>
                      <td className="num py-2.5 pr-5 sm:pr-6">{e.durationS !== null ? formatDuration(e.durationS / 60) : "—"}</td>
                    </tr>
                  ))}
                </DataTable>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No events yet.</p>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
