"use client";

import { NativeSelect } from "@/components/common/field";
import { useClientOptions, useExternalOptions, useIsDesk } from "@/lib/api/queries";

/**
 * The client dropdown (MRF, Apollo, Apollo DC: see lib/clients.ts). As a filter, "" is all clients.
 * `current` is the saved customer of the record being edited: when it is not one of the clients it
 * is listed too, so opening an older trip never changes its customer. `external` also lists the 3PL
 * customers in their own group (invoices and rates are made for them too).
 */
export function ClientSelect({
  value,
  onChange,
  emptyLabel = "All clients",
  current,
  external = false,
  ...props
}: {
  value: string;
  onChange: (customerId: string) => void;
  emptyLabel?: string;
  current?: { id: string; name: string } | null;
  external?: boolean;
  id?: string;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const clients = useClientOptions().data ?? [];
  const desk = useIsDesk();
  const only = desk && clients.length === 1 ? clients[0]! : null;
  const others = useExternalOptions(external).data ?? [];
  const listed = external ? [...clients, ...others] : clients;
  return (
    <NativeSelect aria-label={props.id ? undefined : "Client"} {...props} disabled={props.disabled || !!only} value={only ? only.id : value} onChange={(e) => onChange(e.target.value)}>
      {!only && <option value="">{emptyLabel}</option>}
      {clients.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
      {current && !listed.some((c) => c.id === current.id) && <option value={current.id}>{current.name}</option>}
      {external && others.length > 0 && (
        <optgroup label="3PL (external)">
          {others.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </optgroup>
      )}
    </NativeSelect>
  );
}
