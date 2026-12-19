"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { type CustomerDetail, type GeofenceItem, INDENT_TYPE_LABELS, INDENT_TYPES, type Page, RATE_TYPE_LABELS, RATE_TYPES, type TripDetail } from "@vms/contracts";
import { MapPin, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ClientChoiceSelect, ExternalClientSelect } from "@/components/trips/client-choice";
import { EXTERNAL } from "@/lib/sheet/client-choice";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { FormRow, FormSection, SheetForm } from "@/components/common/sheet-form";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useClientOptions, useIsDesk, useTenantKey, useVendorOptions } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { orNull, useFormState } from "@/lib/forms";
import { CustomFieldsEditor, checkFields, draftsFrom, type FieldDraft } from "./custom-fields";
import { useInvalidateTrips } from "./trip-ui";
import { useAttemptKey } from "@/lib/use-attempt-key";
import { rowKey } from "@/lib/utils";

interface StopDraft {
  key: string;
  /** "site:<id>", "fence:<id>" or "other". */
  place: string;
  name: string;
  latitude: string;
  longitude: string;
}

const newStop = (): StopDraft => ({ key: rowKey(), place: "other", name: "", latitude: "", longitude: "" });

/** ISO → value for <input type="datetime-local"> in local time. */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

function stopsFrom(trip?: TripDetail): StopDraft[] {
  if (!trip) return [newStop(), newStop()];
  return trip.stops.map((s) => ({
    key: rowKey(),
    place: s.customerSiteId ? `site:${s.customerSiteId}` : s.geofenceId ? `fence:${s.geofenceId}` : "other",
    name: s.name,
    latitude: s.latitude?.toString() ?? "",
    longitude: s.longitude?.toString() ?? "",
  }));
}

export function TripForm({ open, onOpenChange, trip }: { open: boolean; onOpenChange: (o: boolean) => void; trip?: TripDetail }) {
  const tenant = useTenantKey();
  const can = useCan();
  const router = useRouter();
  const invalidate = useInvalidateTrips();
  const myVendors = useSession((s) => s.me?.membership?.vendorIds ?? []);
  const vendors = useVendorOptions();
  const desk = useIsDesk();
  const deskClients = useClientOptions(desk).data ?? [];
  const planning = !trip || ["draft", "scheduled", "assigned"].includes(trip.status);

  const f = useFormState({
    vendorId: trip?.vendor.id ?? (myVendors.length === 1 ? myVendors[0]! : ""),
    customerId: trip?.customer?.id ?? "",
    plannedDepartureAt: toLocalInput(trip?.plannedDepartureAt),
    expectedArrivalAt: toLocalInput(trip?.expectedArrivalAt),
    cargoDescription: trip?.cargoDescription ?? "",
    cargoWeightTonnes: trip?.cargoWeightTonnes ?? "",
    packages: trip?.packages?.toString() ?? "",
    rateType: trip?.rateType ?? "",
    rateAmount: trip?.rateAmount ?? "",
    estimatedDistanceKm: trip?.estimatedDistanceKm ?? "",
    lrNumber: trip?.lrNumber ?? "",
    ewayBillNumber: trip?.ewayBillNumber ?? "",
    notes: trip?.notes ?? "",
    indentType: trip?.indentType ?? "actual",
    account: trip?.thirdParty ? "3pl" : "own",
  });
  const [stops, setStops] = useState<StopDraft[]>(() => stopsFrom(trip));
  const [draft, setDraft] = useState(false);
  const [extra, setExtra] = useState<FieldDraft[]>(() => draftsFrom(trip?.customFields));
  const [extraErrors, setExtraErrors] = useState<Record<string, string>>({});
  const v = f.values;

  const customer = useQuery({
    queryKey: [tenant, "customers", "detail", v.customerId],
    queryFn: () => api<CustomerDetail>(`/customers/${v.customerId}`),
    enabled: open && !!v.customerId,
  });
  const fences = useQuery({
    queryKey: [tenant, "geofences", "picker"],
    queryFn: () => api<Page<GeofenceItem>>("/geofences", { query: { status: "active", limit: 500 } }),
    enabled: open && can("geofence.read"),
  });

  const setStop = (i: number, patch: Partial<StopDraft>) => setStops((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const choosePlace = (i: number, place: string) => {
    if (place.startsWith("site:")) {
      const site = customer.data?.sites.find((s) => `site:${s.id}` === place);
      setStop(i, { place, name: site?.name ?? "", latitude: site?.latitude?.toString() ?? "", longitude: site?.longitude?.toString() ?? "" });
    } else if (place.startsWith("fence:")) {
      const g = fences.data?.items.find((x) => `fence:${x.id}` === place);
      setStop(i, { place, name: g?.name ?? "", latitude: g?.center.lat.toString() ?? "", longitude: g?.center.lng.toString() ?? "" });
    } else setStop(i, { place: "other" });
  };

  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: (customFields: NonNullable<TripDetail["customFields"]>) => {
      const stopBody = stops.map((s, i) => ({
        kind: i === 0 ? "pickup" : i === stops.length - 1 ? "drop" : "waypoint",
        name: s.name.trim(),
        latitude: s.latitude ? Number(s.latitude) : null,
        longitude: s.longitude ? Number(s.longitude) : null,
        customerSiteId: s.place.startsWith("site:") ? s.place.slice(5) : null,
        geofenceId: s.place.startsWith("fence:") ? s.place.slice(6) : null,
      }));
      const body = {
        ...(desk ? {} : { vendorId: v.vendorId }),
        customerId: orNull(v.customerId) ?? (desk && deskClients.length === 1 ? deskClients[0]!.id : null),
        plannedDepartureAt: fromLocalInput(v.plannedDepartureAt),
        expectedArrivalAt: fromLocalInput(v.expectedArrivalAt),
        cargoDescription: orNull(v.cargoDescription),
        cargoWeightTonnes: orNull(v.cargoWeightTonnes),
        packages: v.packages ? Number(v.packages) : null,
        ...(desk ? {} : { rateType: orNull(v.rateType), rateAmount: orNull(v.rateAmount) }),
        estimatedDistanceKm: orNull(v.estimatedDistanceKm),
        lrNumber: orNull(v.lrNumber),
        ewayBillNumber: orNull(v.ewayBillNumber),
        notes: orNull(v.notes),
        customFields,
        indentType: v.indentType === "additional" ? "additional" : "actual",
        ...(desk ? {} : { thirdParty: v.account === "3pl" }),
        ...(planning ? { stops: stopBody } : {}),
      };
      if (trip) {
        const editable = planning
          ? body
          : {
              lrNumber: body.lrNumber,
              ewayBillNumber: body.ewayBillNumber,
              expectedArrivalAt: body.expectedArrivalAt,
              cargoDescription: body.cargoDescription,
              cargoWeightTonnes: body.cargoWeightTonnes,
              packages: body.packages,
              ...(desk ? {} : { rateType: body.rateType, rateAmount: body.rateAmount }),
              notes: body.notes,
              customFields: body.customFields,
              indentType: body.indentType,
              ...(desk ? {} : { thirdParty: body.thirdParty }),
            };
        return api<TripDetail>(`/trips/${trip.id}`, { method: "PATCH", body: { ...editable, version: trip.version } });
      }
      return api<TripDetail>("/trips", { method: "POST", body: { ...body, draft }, idempotencyKey: attempt.get() });
    },
    onSuccess: (saved) => {
      attempt.settle();
      invalidate();
      toast.success(trip ? "Trip updated" : `Trip ${saved.code} created`);
      onOpenChange(false);
      if (!trip) router.push(`/trips/view?id=${saved.id}`);
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
    },
  });

  const stopError = (i: number, key: string) => f.errors[`stops.${i}.${key}`];
  const placeOptions = (
    <>
      <option value="other">Other place (enter name)</option>
      {customer.data?.sites.length ? (
        <optgroup label={`${customer.data.name} sites`}>
          {customer.data.sites.map((s) => (
            <option key={s.id} value={`site:${s.id}`}>
              {s.name}
            </option>
          ))}
        </optgroup>
      ) : null}
      {fences.data?.items.length ? (
        <optgroup label="Geofences">
          {fences.data.items.map((g) => (
            <option key={g.id} value={`fence:${g.id}`}>
              {g.name}
            </option>
          ))}
        </optgroup>
      ) : null}
    </>
  );

  return (
    <SheetForm
      open={open}
      onOpenChange={onOpenChange}
      title={trip ? `Edit ${trip.code}` : "New trip"}
      description={trip && !planning ? "The route and departure are fixed once the trip is dispatched." : `Plan the route, timing${desk ? " and cargo" : ", cargo and rate"}. Assign a vehicle on the trip page.`}
      onSubmit={() => {
        const checked = checkFields(extra);
        setExtraErrors(checked.errors);
        if (!Object.keys(checked.errors).length) save.mutate(checked.fields);
      }}
      submitLabel={trip ? "Save changes" : draft ? "Save draft" : "Create trip"}
      busy={save.isPending}
      error={f.formError}
    >
      <FormSection title="Customer">
        <FormRow>
          {!desk && <Field label="Truck owner" error={f.errors.vendorId}>
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={v.vendorId} onChange={f.set("vendorId")} required disabled={!planning || !!trip?.vehicle}>
                <option value="">Choose…</option>
                {vendors.data?.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>}
          <Field label="Client" hint={desk ? undefined : "Optional"} error={f.errors.customerId ?? f.errors.thirdParty}>
            {(id, d) => (
              <ClientChoiceSelect
                id={id}
                aria-describedby={d}
                value={v.account === "3pl" ? EXTERNAL : v.customerId}
                onChange={(c) => (c === EXTERNAL ? (f.setValue("account", "3pl"), f.setValue("customerId", trip?.customer?.id ?? "")) : (f.setValue("account", "own"), f.setValue("customerId", c)))}
                emptyLabel="None"
                current={trip?.customer ? { id: trip.customer.id, name: trip.customer.name } : null}
                disabled={!planning}
              />
            )}
          </Field>
        </FormRow>
        <FormRow>
          <Field label="Indent type" error={f.errors.indentType}>
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={v.indentType} onChange={f.set("indentType")}>
                {INDENT_TYPES.map((x) => (
                  <option key={x} value={x}>
                    {INDENT_TYPE_LABELS[x]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {v.account === "3pl" ? (
            <Field label="External client" hint="Optional">
              {(id, d) => <ExternalClientSelect id={id} aria-describedby={d} value={v.customerId} onChange={(c) => f.setValue("customerId", c)} disabled={!planning} />}
            </Field>
          ) : null}
        </FormRow>
      </FormSection>

      <FormSection title="Route">
        {f.errors.stops && <p className="text-sm text-status-critical">{f.errors.stops}</p>}
        <ol className="grid gap-3">
          {stops.map((s, i) => {
            const kind = i === 0 ? "Pickup" : i === stops.length - 1 ? "Drop" : `Waypoint ${i}`;
            return (
              <li key={s.key} className="rounded-[20px] bg-surface-inset p-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                    <MapPin className="size-4 text-ink-3" aria-hidden /> {kind}
                  </span>
                  {i > 0 && i < stops.length - 1 && planning && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setStops((all) => all.filter((_, j) => j !== i))} aria-label={`Remove waypoint ${i}`}>
                      <Trash2 aria-hidden />
                    </Button>
                  )}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label="Place">
                    {(id, d) => (
                      <NativeSelect id={id} aria-describedby={d} value={s.place} onChange={(e) => choosePlace(i, e.target.value)} disabled={!planning} aria-label={`${kind} place`}>
                        {placeOptions}
                      </NativeSelect>
                    )}
                  </Field>
                  <Field label="Name" error={stopError(i, "name")}>
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        value={s.name}
                        onChange={(e) => setStop(i, { name: e.target.value })}
                        required
                        disabled={!planning || s.place !== "other"}
                        aria-label={`${kind} name`}
                      />
                    )}
                  </Field>
                  {s.place === "other" && (
                    <>
                      <Field label="Latitude" hint="For arrival detection" error={stopError(i, "latitude")}>
                        {(id, d) => (
                          <TextInput
                            id={id}
                            aria-describedby={d}
                            inputMode="decimal"
                            value={s.latitude}
                            onChange={(e) => setStop(i, { latitude: e.target.value })}
                            disabled={!planning}
                            placeholder="18.7606"
                          />
                        )}
                      </Field>
                      <Field label="Longitude" error={stopError(i, "longitude")}>
                        {(id, d) => (
                          <TextInput
                            id={id}
                            aria-describedby={d}
                            inputMode="decimal"
                            value={s.longitude}
                            onChange={(e) => setStop(i, { longitude: e.target.value })}
                            disabled={!planning}
                            placeholder="73.8636"
                          />
                        )}
                      </Field>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        {planning && stops.length < 25 && (
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setStops((all) => [...all.slice(0, -1), newStop(), all[all.length - 1]!])}>
            <Plus aria-hidden /> Add waypoint
          </Button>
        )}
      </FormSection>

      <FormSection title="Timing">
        <FormRow>
          <Field label="Planned departure" error={f.errors.plannedDepartureAt} hint={trip ? undefined : "Leave empty to keep a draft"}>
            {(id, d) => <TextInput id={id} aria-describedby={d} type="datetime-local" value={v.plannedDepartureAt} onChange={f.set("plannedDepartureAt")} disabled={!planning} />}
          </Field>
          <Field label="Expected arrival" error={f.errors.expectedArrivalAt}>
            {(id, d) => <TextInput id={id} aria-describedby={d} type="datetime-local" value={v.expectedArrivalAt} onChange={f.set("expectedArrivalAt")} />}
          </Field>
        </FormRow>
      </FormSection>

      <FormSection title={desk ? "Cargo" : "Cargo and rate"}>
        <Field label="Cargo" error={f.errors.cargoDescription}>
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.cargoDescription} onChange={f.set("cargoDescription")} placeholder="Truck tyres, 120 units" />}
        </Field>
        <FormRow>
          <Field label="Weight (t)" error={f.errors.cargoWeightTonnes}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.cargoWeightTonnes} onChange={f.set("cargoWeightTonnes")} />}
          </Field>
          <Field label="Packages" error={f.errors.packages}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="numeric" value={v.packages} onChange={f.set("packages")} />}
          </Field>
        </FormRow>
        {!desk && <FormRow>
          <Field label="Rate" error={f.errors.rateType}>
            {(id, d) => (
              <NativeSelect id={id} aria-describedby={d} value={v.rateType} onChange={f.set("rateType")}>
                <option value="">No rate</option>
                {RATE_TYPES.map((r) => (
                  <option key={r} value={r}>
                    {RATE_TYPE_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Amount (₹)" error={f.errors.rateAmount}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.rateAmount} onChange={f.set("rateAmount")} disabled={!v.rateType} />}
          </Field>
        </FormRow>}
        <Field label="Estimated distance (km)" hint="Calculated from the stops when empty" error={f.errors.estimatedDistanceKm}>
          {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.estimatedDistanceKm} onChange={f.set("estimatedDistanceKm")} disabled={!planning} />}
        </Field>
      </FormSection>

      <FormSection title="Paperwork">
        <FormRow>
          <Field label="LR number" error={f.errors.lrNumber}>
            {(id, d) => <TextInput id={id} aria-describedby={d} value={v.lrNumber} onChange={f.set("lrNumber")} />}
          </Field>
          <Field label="E-way bill" hint="12 digits" error={f.errors.ewayBillNumber}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="numeric" value={v.ewayBillNumber} onChange={f.set("ewayBillNumber")} />}
          </Field>
        </FormRow>
        <div className="grid gap-2">
          <p className="text-sm font-semibold">More details</p>
          <CustomFieldsEditor rows={extra} onChange={setExtra} errors={{ ...f.errors, ...extraErrors }} />
        </div>
        <Field label="Notes" error={f.errors.notes}>
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.notes} onChange={f.set("notes")} />}
        </Field>
        {!trip && (
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} className="size-4 accent-[var(--brand)]" />
            Keep as a draft
          </label>
        )}
      </FormSection>
    </SheetForm>
  );
}
