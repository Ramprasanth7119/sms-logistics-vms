"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AdvanceItem,
  BOARD_STATUS_LABELS,
  INDENT_TYPE_LABELS,
  INDENT_TYPES,
  LANE_CHARGE_LABELS,
  type LaneCosts,
  type BoardResponse,
  type BoardRow,
  type LaneRate,
  type Page,
  TRIP_STATUS_LABELS,
  type TripDetail,
  type TripListItem,
  type TripPlace,
} from "@vms/contracts";
import { placeKey } from "@vms/domain";
import { AlertTriangle, ArrowDownUp, CheckCircle2, ChevronDown, IndianRupee, Loader2, Truck, UserRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ClientChoiceSelect, ExternalClientSelect } from "@/components/trips/client-choice";
import { EXTERNAL } from "@/lib/sheet/client-choice";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { SearchSelect } from "@/components/common/search-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api/client";
import { keys } from "@/lib/api/keys";
import { useClientOptions, useDriverOptions, useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { localToday, tenantTimeZone } from "@/lib/dates";
import { formatMoney, formatPhone } from "@/lib/format";
import { useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { CustomFieldsEditor, checkFields, type FieldDraft } from "./custom-fields";
import { PlacePicker, type PlaceValue } from "./place-picker";

/**
 * Create a trip in one short form: vehicle → its driver fills in → from → to → date → Create trip.
 * Everything else (customer, LR, freight, extra fields) waits in "Optional fields". Uses the same
 * server path as loading a truck on the daily board (POST /board/load), so availability, driver
 * eligibility and the one-trip-per-truck rule are checked there; the trip starts as Assigned
 * ("waiting for loading") unless the truck has already left.
 */

/** Trucks that can take a new trip; the others are listed but cannot be picked. */
const PICKABLE = new Set(["available", "no_driver"]);
const UNDERWAY = new Set(["dispatched", "running", "arrived"]);

interface DriverOption {
  id: string;
  name: string;
  code: string;
  phone: string;
  vehicle: { registrationNumber: string } | null;
}

const EMPTY_PLACE: PlaceValue = { name: "", ref: null };

// The whole board (every vendor): the same cache entry as the daily board's "all" view.
const boardKey = (tenant: string) => keys.board(tenant);
const placesKey = (tenant: unknown) => [tenant, "trips", "places"] as const;
const fetchBoard = () => api<BoardResponse>("/board");
const fetchPlaces = () => api<TripPlace[]>("/trips/places");

/** The daily board (one row per truck), shared with the Trips page's "No load" count. */
export function useTripBoard(enabled: boolean) {
  const tenant = useTenantKey();
  return useQuery({ queryKey: boardKey(tenant), queryFn: fetchBoard, enabled, staleTime: 30_000 });
}

/** Load the vehicles and places in the background (Trips page), so the form opens with its lists ready. */
export function usePrefetchCreateTrip(enabled: boolean) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    void qc.prefetchQuery({ queryKey: boardKey(tenant), queryFn: fetchBoard, staleTime: 30_000 });
    void qc.prefetchQuery({ queryKey: placesKey(tenant), queryFn: fetchPlaces, staleTime: 5 * 60_000 });
  }, [enabled, qc, tenant]);
}

export function CreateTripDialog({
  open,
  onClose,
  vehicle: preset,
  onFullForm,
  repeat,
}: {
  open: boolean;
  onClose: () => void;
  /** Opened for one truck (daily board, Vehicle 360): shown at once, before the board list loads. */
  vehicle?: BoardRow;
  onFullForm?: () => void;
  /** "Repeat trip": what carries over from an earlier trip (not the vehicle, driver, dates, LR or money). */
  repeat?: { customerId: string; thirdParty: boolean; indentType: string; origin: PlaceValue; destination: PlaceValue };
}) {
  const presetVehicle = preset?.vehicleId;
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const [vehicleId, setVehicleId] = useState(presetVehicle ?? "");
  // The driver picked for a vehicle; until one is picked, the vehicle's regular driver goes with it.
  const [driverChoice, setDriverChoice] = useState<{ vehicleId: string; driverId: string } | null>(null);
  const [origin, setOrigin] = useState<PlaceValue>(repeat?.origin ?? EMPTY_PLACE);
  const [destination, setDestination] = useState<PlaceValue>(repeat?.destination ?? EMPTY_PLACE);
  const [moreOpen, setMoreOpen] = useState(false);
  const [extra, setExtra] = useState<FieldDraft[]>([]);
  const [created, setCreated] = useState<TripDetail | null>(null);
  /** The trip advance raised with the trip (or why it could not be). */
  const [advanceResult, setAdvanceResult] = useState<{ advance: AdvanceItem } | { error: string } | null>(null);
  // Trip advance: on by default with the lane's usual amount; the amount can be changed.
  const [giveAdvance, setGiveAdvance] = useState(true);
  const [advanceAmount, setAdvanceAmount] = useState<{ lane: string; value: string } | null>(null);
  const can = useCan();
  const canAdvance = can("advance.request");
  const f = useFormState({ loadingDate: localToday(), customerId: repeat?.customerId ?? "", lrNumber: "", freightAmount: "", start: "", indentType: repeat?.indentType ?? "actual", account: repeat?.thirdParty ? "3pl" : "own" });
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  // One key per attempt: a double click or a retry after a lost response cannot create two trips.
  const attempt = useRef<string>("");
  const fromRef = useRef<HTMLInputElement>(null);
  const vehicleButton = useRef<HTMLDivElement>(null);
  const errors = { ...f.errors, ...localErrors };

  const board = useQuery({
    queryKey: boardKey(tenant),
    queryFn: fetchBoard,
    enabled: open,
    staleTime: 30_000,
    // the daily board's list, if it is already loaded, shows at once
    placeholderData: () => qc.getQueriesData<BoardResponse>({ queryKey: [tenant, "board"] }).find(([, d]) => d?.rows?.length)?.[1],
  });
  const places = useQuery({
    queryKey: placesKey(tenant),
    queryFn: fetchPlaces,
    enabled: open,
    staleTime: 5 * 60_000,
  });
  const clients = useClientOptions(open);
  const active = useQuery({
    queryKey: [tenant, "trips", "list", "create-trip-busy"],
    queryFn: async () => (await api<Page<TripListItem>>("/trips", { query: { view: "active", limit: 200 } })).items,
    enabled: open,
    staleTime: 30_000,
  });

  const rows = useMemo(() => board.data?.rows ?? (preset ? [preset] : undefined), [board.data, preset]);
  const row: BoardRow | undefined = rows?.find((r) => r.vehicleId === vehicleId);
  const driverId = driverChoice?.vehicleId === vehicleId ? driverChoice.driverId : (row?.driver?.id ?? "");
  const drivers = useDriverOptions({ vendorId: row?.vendorId, status: "active" }, { selectedId: driverId || null, enabled: open && !!row });

  const setDriverId = (id: string) => setDriverChoice({ vehicleId, driverId: id });
  const clearError = (...keys: string[]) =>
    setLocalErrors((e) => {
      const next = { ...e };
      for (const k of keys) delete next[k];
      return next;
    });

  const mrf = clients.data?.find((c) => c.label === "MRF");
  const external = f.values.account === "3pl";
  // Own loads default to MRF; an external (3PL) client is usually not listed, so it starts blank.
  const customerId = f.values.customerId || (external ? "" : (mrf?.id ?? ""));
  const driver = drivers.items.find((d) => d.id === driverId);
  const replacement = !!driverId && !!row && driverId !== row.driver?.id;
  const busyDriver = useMemo(() => {
    const m = new Map<string, TripListItem>();
    for (const t of active.data ?? []) if (t.driver && t.status !== "draft" && t.status !== "scheduled") m.set(t.driver.id, t);
    return m;
  }, [active.data]);

  // Rate card for the lane, shown under Freight (used by the server when Freight is blank).
  const [lane, setLane] = useState({ origin: "", destination: "" });
  useEffect(() => {
    const t = setTimeout(() => setLane({ origin: origin.name.trim(), destination: destination.name.trim() }), 350);
    return () => clearTimeout(t);
  }, [origin.name, destination.name]);
  const rate = useQuery({
    queryKey: [tenant, "rates", "lookup", lane.origin, lane.destination, customerId, f.values.loadingDate],
    queryFn: () => api<LaneRate | null>("/rates/lookup", { query: { origin: lane.origin, destination: lane.destination, on: f.values.loadingDate, ...(customerId ? { customerId } : {}) } }),
    enabled: open && moreOpen && lane.origin.length >= 2 && lane.destination.length >= 2,
    staleTime: 60_000,
  });

  // What this lane usually costs, from earlier trips (the booking sheet's charge columns).
  const laneKey = lane.origin.length >= 2 && lane.destination.length >= 2 && placeKey(lane.origin) !== placeKey(lane.destination) ? `${lane.origin}>${lane.destination}` : "";
  const costs = useQuery({
    queryKey: [tenant, "trips", "lane-costs", lane.origin, lane.destination, customerId],
    queryFn: () => api<LaneCosts>("/trips/lane-costs", { query: { origin: lane.origin, destination: lane.destination, ...(customerId ? { customerId } : {}) } }),
    enabled: open && !!laneKey,
    staleTime: 60_000,
  });
  const laneCharges = laneKey && costs.data && `${costs.data.origin}>${costs.data.destination}` === laneKey ? costs.data : null;
  const usual = (key: keyof typeof LANE_CHARGE_LABELS) => laneCharges?.charges.find((c) => c.key === key) ?? null;
  const usualAdvance = usual("tripAdvance");
  const usualFreight = usual("freight");
  const advanceValue = advanceAmount && advanceAmount.lane === laneKey ? advanceAmount.value : usualAdvance ? String(Number(usualAdvance.amount)) : "";

  const vehicleOptions = useMemo(
    () =>
      [...(rows ?? [])]
        .sort((a, b) => Number(PICKABLE.has(b.status)) - Number(PICKABLE.has(a.status)) || a.registrationNumber.localeCompare(b.registrationNumber))
        .map((r) => ({
          value: r.vehicleId,
          label: r.registrationNumber,
          hint: [
            r.status === "available" ? (r.driver ? r.driver.name : "No driver") : BOARD_STATUS_LABELS[r.status],
            r.trip ? `${r.trip.code}${r.trip.destination ? ` → ${r.trip.destination}` : ""}` : null,
            r.status === "available" && r.location ? `at ${r.location}` : null,
          ]
            .filter(Boolean)
            .join(" · "),
          disabled: !PICKABLE.has(r.status),
        })),
    [rows],
  );

  // Until the fleet's drivers load, the vehicle's own driver is shown straight away.
  const driverList: DriverOption[] = drivers.items.length || !drivers.isLoading ? drivers.items : row?.driver ? [{ ...row.driver, code: "", vehicle: null }] : [];
  const driverOptions = driverList.map((d) => {
    const on = busyDriver.get(d.id);
    const underway = on && UNDERWAY.has(on.status) && on.vehicle?.id !== vehicleId;
    return {
      value: d.id,
      label: d.id === row?.driver?.id ? `${d.name} (default)` : d.name,
      hint: [
        formatPhone(d.phone),
        on ? `on ${on.code} · ${on.vehicle?.registrationNumber ?? ""}` : d.vehicle && d.id !== row?.driver?.id ? `drives ${d.vehicle.registrationNumber}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      disabled: !!underway,
    };
  });

  // "Create another" keeps the places and the client (the usual next load is the same lane); the rest starts blank.
  const reset = (keep = true) => {
    setVehicleId("");
    setDriverChoice(null);
    if (!keep) {
      setOrigin(EMPTY_PLACE);
      setDestination(EMPTY_PLACE);
    }
    setExtra([]);
    setLocalErrors({});
    setAdvanceAmount(null);
    setGiveAdvance(true);
    setAdvanceResult(null);
    f.reset({ loadingDate: keep ? f.values.loadingDate : localToday(), customerId: keep ? f.values.customerId : "", lrNumber: "", freightAmount: "", start: "", indentType: "actual", account: keep ? f.values.account : "own" });
    attempt.current = "";
  };

  const save = useMutation({
    mutationFn: async ({ body, advance }: { body: Record<string, unknown>; advance: number | null }) => {
      const t = await api<TripDetail>("/board/load", { method: "POST", body, idempotencyKey: attempt.current });
      let result: typeof advanceResult = null;
      if (advance && t.driver) {
        // The trip is saved either way; a refused advance (limit, permission) is shown, not fatal.
        result = await api<AdvanceItem>("/advances", {
          method: "POST",
          body: {
            driverId: t.driver.id,
            vehicleId: t.vehicle?.id,
            tripId: t.id,
            type: "trip",
            amount: advance,
            requestDate: f.values.loadingDate,
            narration: `Trip advance for ${t.code} (${t.origin.name} → ${t.destination.name})`,
          },
          idempotencyKey: `${attempt.current}:advance`,
        })
          .then((a) => ({ advance: a }))
          .catch((err: unknown) => ({ error: errorMessage(err) }));
      }
      return { t, result };
    },
    onSuccess: ({ t, result }) => {
      for (const k of ["board", "trips", "trip", "vehicles", "vehicle", "advances"]) void qc.invalidateQueries({ queryKey: [tenant, k] });
      attempt.current = "";
      setCreated(t);
      setAdvanceResult(result);
      toast.success(`${t.code} created`);
    },
    onError: (err) => {
      f.fail(err);
      // a rejected request can be fixed and sent again as a new attempt
      attempt.current = "";
    },
  });

  const submit = () => {
    if (save.isPending) return;
    const local: Record<string, string> = {};
    if (!vehicleId) local.vehicleId = "Choose the vehicle";
    else if (row && !PICKABLE.has(row.status)) local.vehicleId = `${row.registrationNumber} is ${BOARD_STATUS_LABELS[row.status].toLowerCase()}`;
    if (vehicleId && !driverId) local.driverId = "This vehicle has no driver: choose one";
    if (origin.name.trim().length < 2) local.origin = "Choose where the trip starts";
    if (destination.name.trim().length < 2) local.destination = "Choose where it goes";
    else if (placeKey(origin.name) === placeKey(destination.name)) local.destination = "Source and destination are the same place";
    if (!f.values.loadingDate) local.loadingDate = "Choose the trip date";
    const freight = f.values.freightAmount.trim();
    if (freight && !(Number(freight) > 0)) local.freightAmount = "Enter an amount, e.g. 38997";
    const custom = checkFields(extra);
    Object.assign(local, custom.errors);
    const advance = canAdvance && giveAdvance && advanceValue.trim() ? Number(advanceValue) : null;
    if (advance !== null && !(advance > 0)) local.advanceAmount = "Enter the advance, e.g. 1500";
    else if (advance && laneCharges?.advanceLimit && advance > Number(laneCharges.advanceLimit.max))
      local.advanceAmount = `Above the trip advance limit of ${formatMoney(laneCharges.advanceLimit.max)}`;
    setLocalErrors(local);
    f.clearErrors();
    if (Object.keys(local).length) {
      if (Object.keys(local).some((k) => k.startsWith("customFields") || k === "freightAmount")) setMoreOpen(true);
      return;
    }
    attempt.current ||= crypto.randomUUID();
    save.mutate({ advance, body: {
      vehicleId,
      driverId: replacement ? driverId : undefined,
      customerId: customerId || undefined,
      origin: origin.name.trim(),
      destination: destination.name.trim(),
      originRef: origin.ref ?? undefined,
      destinationRef: destination.ref ?? undefined,
      loadingDate: f.values.loadingDate,
      lrNumber: f.values.lrNumber.trim() || undefined,
      // blank freight: the rate card (server), else what this lane was charged last
      freightAmount: freight ? Number(freight) : usualFreight?.source === "trips" ? Number(usualFreight.amount) : undefined,
      start: f.values.start === "yes",
      customFields: custom.fields.length ? custom.fields : undefined,
      indentType: f.values.indentType === "additional" ? "additional" : undefined,
      thirdParty: f.values.account === "3pl" ? true : undefined,
    } });
  };

  const optionalCount = [f.values.customerId && f.values.customerId !== mrf?.id, f.values.lrNumber, f.values.freightAmount, f.values.start, f.values.indentType === "additional", f.values.account === "3pl"].filter(Boolean).length + extra.length;
  const serverError = (k: string, ...alt: string[]) => errors[k] ?? alt.map((a) => errors[a]).find(Boolean);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          // phones: the whole screen; larger screens: a centred form
          "max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none",
          "sm:max-h-[min(92dvh,52rem)] sm:max-w-2xl",
        )}
        initialFocus={() => (presetVehicle ? fromRef.current : vehicleButton.current?.querySelector("button")) ?? true}
      >
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>{created ? "Trip created" : "Create trip"}</DialogTitle>
          <DialogDescription>{created ? "Saved and on the daily board." : "Vehicle, source, destination — the driver comes with the vehicle."}</DialogDescription>
        </DialogHeader>

        {created ? (
          <Created trip={created} advance={advanceResult} onAnother={() => { reset(); setCreated(null); }} onClose={onClose} />
        ) : (
          <form
            className="flex min-h-0 flex-1 flex-col"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                submit();
              }
            }}
          >
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-x-hidden overflow-y-auto px-6 pt-1 pb-5">
              {f.formError && <FormError>{f.formError}</FormError>}

              <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                <Field
                  label="Vehicle"
                  error={serverError("vehicleId") ?? (board.isError ? `Could not load the vehicles: ${errorMessage(board.error)}` : undefined)}
                  hint={!row ? "Search by number, e.g. 2165" : undefined}
                >
                  {(id) => (
                    <div ref={vehicleButton}>
                      <SearchSelect
                        id={id}
                        value={vehicleId}
                        loading={board.isLoading}
                        placeholder="Choose the vehicle"
                        searchPlaceholder="Vehicle number"
                        emptyText="No vehicle with this number"
                        options={vehicleOptions}
                        invalid={!!serverError("vehicleId")}
                        onChange={(v) => {
                          setVehicleId(v);
                          clearError("vehicleId", "driverId");
                          // next: where from
                          setTimeout(() => fromRef.current?.focus(), 0);
                        }}
                      />
                    </div>
                  )}
                </Field>
                <Field
                  label="Driver"
                  error={serverError("driverId")}
                  hint={
                    !row
                      ? "Fills in from the vehicle"
                      : replacement
                        ? `For this trip only — ${row.driver ? `${row.driver.name} stays the vehicle's driver` : "the vehicle keeps no regular driver"}.`
                        : row.driver
                          ? "The vehicle's regular driver. Change it if they are away."
                          : "This vehicle has no regular driver."
                  }
                >
                  {(id) => (
                    <SearchSelect
                      id={id}
                      value={driverId}
                      loading={!!row && drivers.isLoading}
                      placeholder={row ? "Choose a driver" : "—"}
                      searchPlaceholder="Driver name or phone"
                      onSearch={drivers.setSearch}
                      footnote={drivers.footnote}
                      options={driverOptions}
                      invalid={!!serverError("driverId")}
                      onChange={setDriverId}
                    />
                  )}
                </Field>
              </div>

              {row && <VehicleCard row={row} driver={driver ?? null} replacement={replacement} />}

              <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-2">
                <Field label="From (source)" error={serverError("origin", "stops.0.name")}>
                  {(id, d) => (
                    <PlacePicker
                      ref={fromRef}
                      id={id}
                      kind="pickup"
                      describedBy={d}
                      value={origin}
                      onChange={(v) => {
                        setOrigin(v);
                        clearError("origin");
                      }}
                      places={places.data}
                      loading={places.isLoading}
                      failed={places.isError}
                      invalid={!!serverError("origin", "stops.0.name")}
                      placeholder="Plant, e.g. TVT or AKM"
                    />
                  )}
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="justify-self-center sm:mt-7"
                  aria-label="Swap source and destination"
                  title="Swap"
                  onClick={() => {
                    setOrigin(destination);
                    setDestination(origin);
                  }}
                >
                  <ArrowDownUp className="sm:rotate-90" aria-hidden />
                </Button>
                <Field label="To (destination)" error={serverError("destination", "stops.1.name")}>
                  {(id, d) => (
                    <PlacePicker
                      id={id}
                      kind="drop"
                      describedBy={d}
                      value={destination}
                      onChange={(v) => {
                        setDestination(v);
                        clearError("destination");
                      }}
                      places={places.data}
                      loading={places.isLoading}
                      failed={places.isError}
                      invalid={!!serverError("destination", "stops.1.name")}
                      placeholder="e.g. SALEM FDC"
                    />
                  )}
                </Field>
              </div>

              {laneKey && (
                <LaneChargesPanel
                  costs={laneCharges}
                  loading={costs.isFetching && !laneCharges}
                  canAdvance={canAdvance}
                  hasDriver={!!driverId}
                  give={giveAdvance}
                  onGive={setGiveAdvance}
                  amount={advanceValue}
                  onAmount={(v) => {
                    setAdvanceAmount({ lane: laneKey, value: v });
                    clearError("advanceAmount");
                  }}
                  error={errors.advanceAmount}
                />
              )}

              <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                <Field label="Trip date" error={serverError("loadingDate", "plannedDepartureAt")} hint={f.values.loadingDate === localToday() ? "Today" : undefined}>
                  {(id, d) => <TextInput id={id} aria-describedby={d} type="date" value={f.values.loadingDate} onChange={f.set("loadingDate")} required />}
                </Field>
              </div>

              <section className="rounded-[20px] bg-surface-inset">
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center justify-between gap-2 rounded-[20px] px-4 py-3 text-left text-sm font-semibold"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((o) => !o)}
                >
                  <span>
                    Optional fields
                    <span className="ml-2 text-[13px] font-normal text-ink-3">
                      {optionalCount ? `${optionalCount} filled` : `Client${mrf ? " (MRF)" : ""}, LR number, freight, more`}
                    </span>
                  </span>
                  <ChevronDown className={cn("size-4 text-ink-3 transition-transform duration-200 ease-[var(--ease-out)]", moreOpen && "rotate-180")} aria-hidden />
                </button>
                {moreOpen && (
                  <div className="grid gap-4 px-4 pt-1 pb-4">
                    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                      <Field label="Client" error={serverError("customerId", "thirdParty")}>
                        {(id, d) => (
                          <ClientChoiceSelect
                            id={id}
                            aria-describedby={d}
                            value={external ? EXTERNAL : customerId}
                            emptyLabel={mrf ? undefined : "Not set"}
                            onChange={(c) => (c === EXTERNAL ? (f.setValue("account", "3pl"), f.setValue("customerId", "")) : (f.setValue("account", "own"), f.setValue("customerId", c)))}
                          />
                        )}
                      </Field>
                      {external && (
                        <Field label="External client" hint="Optional">
                          {(id, d) => <ExternalClientSelect id={id} aria-describedby={d} value={f.values.customerId} onChange={(c) => f.setValue("customerId", c)} />}
                        </Field>
                      )}
                      <Field label="LR number" error={serverError("lrNumber")}>
                        {(id, d) => <TextInput id={id} aria-describedby={d} value={f.values.lrNumber} onChange={f.set("lrNumber")} maxLength={40} placeholder="e.g. 24170" />}
                      </Field>
                      <Field
                        label="Freight ₹"
                        error={serverError("freightAmount", "rateAmount")}
                        hint={
                          rate.data
                            ? `Rate card ${formatMoney(rate.data.freight)} — used if left blank`
                            : usualFreight?.source === "trips"
                              ? `Last charged on this lane ${formatMoney(usualFreight.amount)} — used if left blank`
                              : lane.origin && lane.destination && !rate.isFetching
                                ? "No rate card for this lane"
                                : "Blank: the lane's rate card"
                        }
                      >
                        {(id, d) => (
                          <TextInput
                            id={id}
                            aria-describedby={d}
                            inputMode="decimal"
                            value={f.values.freightAmount}
                            onChange={f.set("freightAmount")}
                            placeholder={rate.data ? String(Number(rate.data.freight)) : usualFreight ? String(Number(usualFreight.amount)) : undefined}
                          />
                        )}
                      </Field>
                      <Field label="Indent type" error={serverError("indentType")}>
                        {(id, d) => (
                          <NativeSelect id={id} aria-describedby={d} value={f.values.indentType} onChange={f.set("indentType")}>
                            {INDENT_TYPES.map((x) => (
                              <option key={x} value={x}>
                                {INDENT_TYPE_LABELS[x]}
                              </option>
                            ))}
                          </NativeSelect>
                        )}
                      </Field>
                      <label className="flex items-start gap-2 self-end pb-2 text-sm">
                        <input type="checkbox" className="mt-0.5 size-4 accent-[var(--brand)]" checked={f.values.start === "yes"} onChange={(e) => f.setValue("start", e.target.checked ? "yes" : "")} />
                        <span>
                          Truck has already left
                          <span className="block text-[13px] text-ink-3">Starts the trip now (in transit).</span>
                        </span>
                      </label>
                    </div>
                    <div className="grid gap-2">
                      <p className="text-sm font-medium">
                        More details <span className="font-normal text-ink-3">— any name and value, kept on the trip</span>
                      </p>
                      <CustomFieldsEditor
                        rows={extra}
                        onChange={(next) => {
                          setExtra(next);
                          clearError(...Object.keys(localErrors).filter((k) => k.startsWith("customFields")));
                        }}
                        errors={errors}
                      />
                    </div>
                  </div>
                )}
              </section>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-border px-6 py-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
              {onFullForm && (
                <button type="button" className="mr-auto min-h-9 rounded-full text-[13px] text-ink-3 underline-offset-2 hover:text-foreground hover:underline" onClick={onFullForm}>
                  Waypoints or a draft? Full form
                </button>
              )}
              <span className="hidden text-xs text-ink-4 sm:inline">Ctrl + Enter</span>
              <Button type="button" variant="outline" onClick={onClose} className={cn(!onFullForm && "ml-auto")}>
                Cancel
              </Button>
              <Button type="submit" size="lg" disabled={save.isPending} className="min-w-36 max-sm:flex-1">
                {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {save.isPending ? "Creating…" : "Create trip"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function VehicleCard({ row, driver, replacement }: { row: BoardRow; driver: DriverOption | null; replacement: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-[20px] bg-surface-inset px-4 py-3 text-sm sm:grid-cols-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <Truck className="size-5 shrink-0 text-ink-3" aria-hidden />
        <div className="min-w-0">
          <p className="num text-base font-semibold">{row.registrationNumber}</p>
          <p className="truncate text-xs text-muted-foreground">
            {BOARD_STATUS_LABELS[row.status]} · {row.vendorName}
            {row.location ? ` · at ${row.location}` : ""}
          </p>
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        <UserRound className="size-5 shrink-0 text-ink-3" aria-hidden />
        <div className="min-w-0">
          <p className="truncate font-medium">
            {driver?.name ?? row.driver?.name ?? "No driver"}
            {replacement && <span className="tone-warning ml-1.5 inline-flex h-[22px] items-center rounded-full px-2.5 text-xs font-semibold">This trip only</span>}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {driver ? [formatPhone(driver.phone), driver.code].filter(Boolean).join(" · ") : row.driver ? formatPhone(row.driver.phone) : "Choose a driver for this trip"}
          </p>
        </div>
      </div>
    </div>
  );
}

function Created({
  trip,
  advance,
  onAnother,
  onClose,
}: {
  trip: TripDetail;
  advance: { advance: AdvanceItem } | { error: string } | null;
  onAnother: () => void;
  onClose: () => void;
}) {
  return (
    <div className="grid content-start gap-4 overflow-y-auto px-6 pt-1 pb-6">
      <div className="tone-good flex items-start gap-3 rounded-[20px] px-4 py-3.5">
        <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 text-sm">
          <p className="num text-base font-semibold text-foreground">{trip.code}</p>
          <p>
            {trip.vehicle?.registrationNumber ?? "—"} · {trip.driver?.name ?? "no driver"}
          </p>
          <p className="font-medium">
            {trip.origin.name} → {trip.destination.name}
          </p>
          <p className="text-muted-foreground">
            {TRIP_STATUS_LABELS[trip.status]}
            {trip.plannedDepartureAt && ` · ${new Date(trip.plannedDepartureAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: tenantTimeZone() })}`}
            {trip.rateAmount && ` · freight ${formatMoney(trip.rateAmount)}`}
            {trip.lrNumber && ` · LR ${trip.lrNumber}`}
          </p>
          {trip.customFields.length > 0 && <p className="text-muted-foreground">{trip.customFields.map((c) => `${c.label}: ${c.value}`).join(" · ")}</p>}
        </div>
      </div>
      {advance && "advance" in advance && (
        <p className="flex items-start gap-2 rounded-[20px] bg-surface-inset px-4 py-3 text-sm">
          <IndianRupee className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
          <span>
            Trip advance <span className="num font-semibold">{advance.advance.code}</span> of {formatMoney(advance.advance.amount)} for {trip.driver?.name}{" "}
            {advance.advance.status === "paid" ? "recorded as paid." : "requested — accounts will pay it from Advances."}
          </span>
        </p>
      )}
      {advance && "error" in advance && (
        <p className="tone-warning flex items-start gap-2 rounded-[20px] px-4 py-3 text-sm" role="alert">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            The trip is saved, but the trip advance was not raised: {advance.error}{" "}
            <Link href="/advances" className="font-medium underline underline-offset-2" onClick={onClose}>
              Raise it on Advances
            </Link>
          </span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={onAnother} autoFocus className="max-sm:flex-1">
          Create another
        </Button>
        <Button variant="outline" nativeButton={false} render={<Link href={`/trips/view?id=${trip.id}`} onClick={onClose} />} className="max-sm:flex-1">
          Open trip
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** The lane's usual charges (from earlier trips) and the trip advance to give with this trip. */
function LaneChargesPanel({
  costs,
  loading,
  canAdvance,
  hasDriver,
  give,
  onGive,
  amount,
  onAmount,
  error,
}: {
  costs: LaneCosts | null;
  loading: boolean;
  canAdvance: boolean;
  hasDriver: boolean;
  give: boolean;
  onGive: (v: boolean) => void;
  amount: string;
  onAmount: (v: string) => void;
  error?: string;
}) {
  if (loading || !costs) return <p className="rounded-[20px] bg-surface-inset px-4 py-3 text-[13px] text-ink-3">Looking up the charges on this lane…</p>;
  const advance = costs.charges.find((c) => c.key === "tripAdvance");
  const others = costs.charges.filter((c) => c.key !== "tripAdvance");
  const range = (c: (typeof costs.charges)[number]) => (c.min !== c.max ? ` (${formatMoney(c.min)}–${formatMoney(c.max)})` : "");
  const when = costs.lastTripAt ? new Date(costs.lastTripAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: tenantTimeZone() }) : null;
  return (
    <section className="grid gap-3 rounded-[20px] bg-surface-inset px-4 py-4" aria-label="Charges on this lane">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-semibold">Charges on this lane</p>
        <p className="text-[13px] text-ink-3">
          {costs.trips ? `From ${costs.trips} earlier trip${costs.trips === 1 ? "" : "s"}${when ? ` · last ${when}` : ""}` : "New lane — no earlier trips"}
        </p>
      </div>
      {others.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          {others.map((c) => (
            <div key={c.key} className="min-w-0">
              <dt className="text-[13px] text-ink-3">
                {LANE_CHARGE_LABELS[c.key]}
                {c.source === "rate_card" && " · rate card"}
              </dt>
              <dd className="num font-medium" title={range(c) ? `Seen ${range(c).trim()}` : undefined}>
                {formatMoney(c.amount)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {canAdvance && (
        <div className="grid gap-1.5 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={give} onChange={(e) => onGive(e.target.checked)} />
              Give trip advance
            </label>
            <div className="relative w-36">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">₹</span>
              <TextInput
                aria-label="Trip advance amount"
                aria-invalid={!!error || undefined}
                inputMode="decimal"
                className="num pl-7"
                value={amount}
                disabled={!give}
                onChange={(e) => onAmount(e.target.value)}
                placeholder="1500"
              />
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-xs text-status-critical">
              {error}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {advance
                ? advance.source === "trips"
                  ? `Usually ${formatMoney(advance.amount)} on this lane${range(advance)}.`
                  : `No advance on this lane yet; usually ${formatMoney(advance.amount)} per trip.`
                : "No trip advance recorded yet."}
              {costs.advanceLimit && ` Limit ${formatMoney(costs.advanceLimit.max)}.`}
              {give && (hasDriver ? " Requested for the driver when the trip is created." : " Choose a driver to give it.")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
