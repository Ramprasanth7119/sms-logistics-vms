"use client";

import { TRIP_FIELD_LIMIT, TRIP_FIELD_TYPES, type TripCustomField, type TripFieldType, tripCustomFields } from "@vms/contracts";
import { Plus, X } from "lucide-react";
import { NativeSelect, TextInput } from "@/components/common/field";
import { Button } from "@/components/ui/button";

/**
 * Extra name/value details on a trip ("Shipment ID", "Reference No." …). The suggestions are the
 * booking sheet's own columns that have no box on the trip; anything else can be typed. Saved on
 * the trip as a short typed list (see tripCustomField), so numbers and dates are checked.
 */

export interface FieldDraft {
  key: string;
  label: string;
  type: TripFieldType;
  value: string;
}

/** Columns of the client's Today Booking sheet without a trip box of their own, plus map points. */
export const FIELD_SUGGESTIONS: { label: string; type: TripFieldType }[] = [
  { label: "Shipment ID", type: "text" },
  { label: "Reference No.", type: "text" },
  { label: "Trip No", type: "text" },
  { label: "Consignee", type: "text" },
  { label: "Product", type: "text" },
  { label: "Delivery Date", type: "date" },
  { label: "Latitude", type: "number" },
  { label: "Longitude", type: "number" },
];

const TYPE_LABELS: Record<TripFieldType, string> = { text: "Text", number: "Number", date: "Date" };

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random()));

export const draftsFrom = (list: TripCustomField[] | undefined): FieldDraft[] => (list ?? []).map((f) => ({ key: newKey(), label: f.label, type: f.type, value: f.value }));

/** The rows ready to send (empty rows dropped), or the errors keyed like the server's (`customFields.0.value`). */
export function checkFields(rows: FieldDraft[]): { fields: TripCustomField[]; errors: Record<string, string> } {
  const filled = rows.filter((r) => r.label.trim() || r.value.trim());
  const fields = filled.map((r) => ({ label: r.label.trim(), type: r.type, value: r.value.trim() }));
  const parsed = tripCustomFields.safeParse(fields);
  const errors: Record<string, string> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      // map the index among filled rows back to the row on screen
      const i = typeof issue.path[0] === "number" ? rows.indexOf(filled[issue.path[0]]!) : -1;
      errors[i >= 0 ? `customFields.${i}.${String(issue.path[1] ?? "value")}` : "customFields"] ??= issue.message;
    }
  }
  return { fields, errors };
}

export function CustomFieldsEditor({ rows, onChange, errors = {} }: { rows: FieldDraft[]; onChange: (rows: FieldDraft[]) => void; errors?: Record<string, string> }) {
  const used = new Set(rows.map((r) => r.label.trim().toLowerCase()));
  const add = (label = "", type: TripFieldType = "text") => onChange([...rows, { key: newKey(), label, type, value: "" }]);
  const set = (i: number, patch: Partial<FieldDraft>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch, ...(patch.type && patch.type !== r.type ? { value: "" } : {}) } : r)));
  const full = rows.length >= TRIP_FIELD_LIMIT;
  return (
    <div className="grid gap-2">
      {rows.length > 0 && (
        <ul className="grid gap-2">
          {rows.map((r, i) => {
            const labelError = errors[`customFields.${i}.label`];
            const valueError = errors[`customFields.${i}.value`] ?? errors[`customFields.${i}.type`];
            return (
              <li key={r.key} className="grid gap-1">
                <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_2.5rem] gap-2 sm:grid-cols-[minmax(0,1.1fr)_7.5rem_minmax(0,1.3fr)_2.5rem]">
                  <TextInput
                    aria-label={`Field ${i + 1} name`}
                    aria-invalid={!!labelError || undefined}
                    value={r.label}
                    onChange={(e) => set(i, { label: e.target.value })}
                    placeholder="Field name"
                    maxLength={40}
                    list="trip-field-names"
                    className="col-span-2 sm:col-span-1"
                  />
                  <Button type="button" variant="ghost" size="icon" className="sm:order-last" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.label || `field ${i + 1}`}`}>
                    <X aria-hidden />
                  </Button>
                  <NativeSelect aria-label={`Field ${i + 1} type`} value={r.type} onChange={(e) => set(i, { type: e.target.value as TripFieldType })}>
                    {TRIP_FIELD_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {TYPE_LABELS[t]}
                      </option>
                    ))}
                  </NativeSelect>
                  <TextInput
                    aria-label={`${r.label || `Field ${i + 1}`} value`}
                    aria-invalid={!!valueError || undefined}
                    className="col-span-2 sm:col-span-1"
                    type={r.type === "date" ? "date" : "text"}
                    inputMode={r.type === "number" ? "decimal" : undefined}
                    value={r.value}
                    onChange={(e) => set(i, { value: e.target.value })}
                    placeholder={r.type === "number" ? "e.g. 78.1234" : "Value"}
                    maxLength={200}
                  />
                </div>
                {(labelError || valueError) && (
                  <p role="alert" className="text-xs text-status-critical">
                    {labelError ?? valueError}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {errors.customFields && <p className="text-xs text-status-critical">{errors.customFields}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="outline" size="sm" onClick={() => add()} disabled={full}>
          <Plus aria-hidden /> Add field
        </Button>
        {FIELD_SUGGESTIONS.filter((s) => !used.has(s.label.toLowerCase())).map((s) => (
          <button
            key={s.label}
            type="button"
            disabled={full}
            onClick={() => add(s.label, s.type)}
            className="inline-flex h-8 items-center rounded-full bg-surface-warm px-3 text-[0.8125rem] font-medium text-ink-2 transition-colors duration-[120ms] hover:bg-surface-sunken hover:text-foreground disabled:opacity-50"
          >
            + {s.label}
          </button>
        ))}
      </div>
      <datalist id="trip-field-names">
        {FIELD_SUGGESTIONS.map((s) => (
          <option key={s.label} value={s.label} />
        ))}
      </datalist>
    </div>
  );
}

/** Read-only list for the trip page. */
export function CustomFieldsList({ fields }: { fields: TripCustomField[] }) {
  if (!fields.length) return null;
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm">
      {fields.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="truncate text-[0.8125rem] text-ink-3">{f.label}</dt>
          <dd className="break-words tabular-nums">{f.type === "date" ? new Date(`${f.value}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : f.value}</dd>
        </div>
      ))}
    </dl>
  );
}
