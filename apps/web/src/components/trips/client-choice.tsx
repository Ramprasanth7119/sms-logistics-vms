"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page } from "@vms/contracts";
import { NativeSelect } from "@/components/common/field";
import { api } from "@/lib/api/client";
import { useClientOptions, useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { EXTERNAL } from "@/lib/sheet/client-choice";

type Common = { id?: string; className?: string; disabled?: boolean; "aria-describedby"?: string; "aria-label"?: string };

/** One dropdown: the main clients, then 3PL (external). `current` keeps an older trip's own customer listed. */
export function ClientChoiceSelect({
  value,
  onChange,
  emptyLabel,
  current,
  ...props
}: Common & { value: string; onChange: (choice: string) => void; emptyLabel: string; current?: { id: string; name: string } | null }) {
  const clients = useClientOptions().data ?? [];
  return (
    <NativeSelect aria-label={props.id ? undefined : "Client"} {...props} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {clients.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
      {current && !clients.some((c) => c.id === current.id) && <option value={current.id}>{current.name}</option>}
      <option value={EXTERNAL}>3PL (external)</option>
    </NativeSelect>
  );
}

/** The other customers (not MRF, Apollo, Apollo DC) for a 3PL trip. Blank = not listed. */
export function ExternalClientSelect({ value, onChange, disabled, id, ...props }: Common & { value: string; onChange: (customerId: string) => void }) {
  const tenant = useTenantKey();
  const can = useCan();
  const clients = useClientOptions().data ?? [];
  const all = useQuery({
    queryKey: [tenant, "customers", "options"],
    queryFn: async () => (await api<Page<{ id: string; name: string; code: string }>>("/customers", { query: { limit: 200 } })).items,
    enabled: can("customer.read"),
    staleTime: 5 * 60_000,
    select: (items) => items,
  });
  const others = (all.data ?? []).filter((c) => !clients.some((k) => k.id === c.id));
  return (
    <NativeSelect id={id} {...props} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">External client (not listed)</option>
      {others.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </NativeSelect>
  );
}
