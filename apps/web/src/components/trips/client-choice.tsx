"use client";

import { NativeSelect } from "@/components/common/field";
import { useClientOptions, useExternalOptions, useIsDesk } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { EXTERNAL } from "@/lib/sheet/client-choice";

type Common = { id?: string; className?: string; disabled?: boolean; "aria-describedby"?: string; "aria-label"?: string };

/** One dropdown: the main clients, then 3PL (external). `current` keeps an older trip's own customer listed; without `emptyLabel` there is no blank choice. */
export function ClientChoiceSelect({
  value,
  onChange,
  emptyLabel,
  current,
  ...props
}: Common & { value: string; onChange: (choice: string) => void; emptyLabel?: string; current?: { id: string; name: string } | null }) {
  const clients = useClientOptions().data ?? [];
  // A Trip Desk: only its own clients, no 3PL; with a single client the dropdown is fixed on it.
  const desk = useIsDesk();
  const only = desk && clients.length === 1 ? clients[0]! : null;
  return (
    <NativeSelect aria-label={props.id ? undefined : "Client"} {...props} disabled={props.disabled || !!only} value={only ? only.id : value} onChange={(e) => onChange(e.target.value)}>
      {emptyLabel && !only && <option value="">{emptyLabel}</option>}
      {clients.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
      {current && !clients.some((c) => c.id === current.id) && <option value={current.id}>{current.name}</option>}
      {!desk && <option value={EXTERNAL}>3PL (external)</option>}
    </NativeSelect>
  );
}

/** The other customers (not MRF, Apollo, Apollo DC) for a 3PL trip. Blank = not listed. */
export function ExternalClientSelect({ value, onChange, disabled, id, ...props }: Common & { value: string; onChange: (customerId: string) => void }) {
  const can = useCan();
  const others = useExternalOptions(can("customer.read")).data ?? [];
  return (
    <NativeSelect id={id} {...props} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">External client (not listed)</option>
      {others.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </NativeSelect>
  );
}
