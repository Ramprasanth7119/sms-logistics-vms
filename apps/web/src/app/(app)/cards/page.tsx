"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CARD_FLAG_LABELS, CARD_TYPE_LABELS, CARD_TYPES, type CardItem, type CardType, type Page, type StatementLineItem, type StatementResult } from "@vms/contracts";
import { CreditCard, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, PageHeader, Panel, Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { Field, NativeSelect, TextInput } from "@/components/common/field";
import { FormDialog } from "@/components/common/form-dialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useTenantKey, useVehicleOptions } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";
import { orUndefined, useFormState } from "@/lib/forms";
import { useAttemptKey } from "@/lib/use-attempt-key";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

function VehicleSelect({ value, onChange, id, describedBy }: { value: string; onChange: (v: string) => void; id: string; describedBy?: string }) {
  const vehicles = useVehicleOptions();
  return (
    <NativeSelect id={id} aria-describedby={describedBy} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">No vehicle</option>
      {vehicles.items.map((v) => (
        <option key={v.id} value={v.id}>
          {v.registrationNumber}
        </option>
      ))}
    </NativeSelect>
  );
}

/** Add a card, or move an existing one to another vehicle from a day. */
function CardForm({ card, onClose }: { card?: CardItem; onClose: () => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const can = useCan();
  const attempt = useAttemptKey();
  const f = useFormState({ type: "fuel", number: "", provider: "", vehicleId: card?.vehicle?.id ?? "", from: today() });
  const v = f.values;
  const save = useMutation({
    mutationFn: () =>
      card
        ? api<CardItem>(`/cards/${card.id}/assign`, { method: "POST", body: { vehicleId: v.vehicleId || null, from: v.from, version: card.version }, idempotencyKey: attempt.get() })
        : api<CardItem>("/cards", { method: "POST", body: { type: v.type, number: v.number, provider: orUndefined(v.provider), vehicleId: v.vehicleId || null, from: v.from }, idempotencyKey: attempt.get() }),
    onSuccess: (saved) => {
      attempt.settle();
      void qc.invalidateQueries({ queryKey: [tenant, "cards"] });
      toast.success(`Card ${saved.number} saved${saved.rematched ? `; ${saved.rematched} earlier line(s) now have a vehicle` : ""}`);
      onClose();
      // Lines from the new holding on that are still unmatched could not be given the vehicle.
      if (saved.vehicle && saved.heldSince && (saved.type === "fuel" || can("finance.read"))) {
        api<Page<StatementLineItem>>("/card-statement-lines", { query: { unmatched: "true", kind: saved.type, cardNumber: saved.number, from: saved.heldSince, limit: 50 } }).then(
          (left) => {
            if (!left.items.length) return;
            const n = `${left.items.length}${left.nextCursor ? "+" : ""}`;
            toast.warning(saved.active ? `${n} earlier line(s) of card ${saved.number} could not be given the vehicle (for example a closed period or a fill already recorded that day). They stay under "Statement lines without a vehicle".` : `Card ${saved.number} is inactive, so its ${n} earlier line(s) stay without a vehicle until it is made active again.`);
          },
          () => toast.warning(`Card ${saved.number} saved, but the check for earlier lines without a vehicle failed. See "Statement lines without a vehicle".`),
        );
      }
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
    },
  });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={card ? `Move card ${card.number}` : "Add a card"} description="The vehicle holds the card from the chosen day; the earlier holder keeps the days before it." onSubmit={() => save.mutate()} busy={save.isPending} error={f.formError} className="sm:max-w-lg">
      <div className="grid gap-4 px-5 py-4 sm:px-6">
        {!card && (
          <>
            <Field label="Card type" error={f.errors.type}>
              {(id, d) => (
                <NativeSelect id={id} aria-describedby={d} value={v.type} onChange={f.set("type")}>
                  {CARD_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {CARD_TYPE_LABELS[t]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label="Card number" error={f.errors.number}>
              {(id, d) => <TextInput id={id} aria-describedby={d} value={v.number} onChange={f.set("number")} />}
            </Field>
            <Field label="Bunk, company or bank" error={f.errors.provider}>
              {(id, d) => <TextInput id={id} aria-describedby={d} value={v.provider} onChange={f.set("provider")} />}
            </Field>
          </>
        )}
        <Field label="Vehicle" error={f.errors.vehicleId}>
          {(id, d) => <VehicleSelect id={id} describedBy={d} value={v.vehicleId} onChange={(x) => f.setValue("vehicleId", x)} />}
        </Field>
        <Field label="From" error={f.errors.from}>
          {(id, d) => <TextInput id={id} aria-describedby={d} type="date" value={v.from} onChange={f.set("from")} />}
        </Field>
      </div>
    </FormDialog>
  );
}

/** One statement line at a time: the card number resolves to the vehicle that held it that day. */
function StatementForm({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const tenant = useTenantKey();
  const can = useCan();
  const attempt = useAttemptKey();
  const f = useFormState({ kind: "fuel", date: today(), cardNumber: "", place: "", litres: "", amount: "", reference: "" });
  const [last, setLast] = useState<string | null>(null);
  const [possibleDuplicate, setPossibleDuplicate] = useState(false);
  const [separate, setSeparate] = useState(false);
  const v = f.values;
  const save = useMutation({
    mutationFn: () =>
      api<StatementResult>("/card-statements", {
        method: "POST",
        idempotencyKey: attempt.get(),
        body: {
          lines: [
            {
              ...(v.kind === "fuel" ? { kind: "fuel", date: v.date, cardNumber: v.cardNumber, bunk: v.place, litres: v.litres, amount: v.amount, billNumber: orUndefined(v.reference) } : { kind: "toll", date: v.date, cardNumber: v.cardNumber, plaza: v.place, amount: v.amount, reference: orUndefined(v.reference) }),
              ...(possibleDuplicate && separate ? { allowDuplicate: true } : {}),
            },
          ],
        },
      }),
    onSuccess: (r) => {
      attempt.settle();
      const x = r.results[0]!;
      if (x.outcome !== "saved") {
        if (x.outcome === "duplicate") setPossibleDuplicate(true);
        f.fail(new Error(x.message ?? "The line was not saved"));
        return;
      }
      setPossibleDuplicate(false);
      setSeparate(false);
      setLast(x.message ? `Saved. ${x.message}` : x.flag ? `Saved, but ${CARD_FLAG_LABELS[x.flag].toLowerCase()}. Add the card to match it.` : `Saved against ${x.vehicle?.registrationNumber}.`);
      void qc.invalidateQueries({ queryKey: [tenant, "cards"] });
      f.reset({ ...v, cardNumber: "", litres: "", amount: "", reference: "" });
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
    },
  });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Enter a statement line" description={last ?? "Fuel bunk or FASTag statement, one line at a time."} onSubmit={() => save.mutate()} submitLabel="Save line" busy={save.isPending} error={f.formError} className="sm:max-w-lg">
      <div className="grid gap-4 px-5 py-4 sm:px-6">
        <Field label="Statement type">
          {(id, d) => (
            <NativeSelect id={id} aria-describedby={d} value={v.kind} onChange={f.set("kind")}>
              <option value="fuel">Fuel bunk</option>
              {can("finance.create") && <option value="toll">FASTag / toll</option>}
            </NativeSelect>
          )}
        </Field>
        <Field label="Date" error={f.errors.date}>
          {(id, d) => <TextInput id={id} aria-describedby={d} type="date" value={v.date} onChange={f.set("date")} />}
        </Field>
        <Field label="Card number" error={f.errors.cardNumber}>
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.cardNumber} onChange={f.set("cardNumber")} />}
        </Field>
        <Field label={v.kind === "fuel" ? "Bunk" : "Toll plaza"} error={f.errors.place}>
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.place} onChange={f.set("place")} />}
        </Field>
        {v.kind === "fuel" && (
          <Field label="Litres" error={f.errors.litres}>
            {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.litres} onChange={f.set("litres")} />}
          </Field>
        )}
        <Field label="Amount (₹)" error={f.errors.amount}>
          {(id, d) => <TextInput id={id} aria-describedby={d} inputMode="decimal" value={v.amount} onChange={f.set("amount")} />}
        </Field>
        <Field label={v.kind === "fuel" ? "Bill number" : "Reference"} error={f.errors.reference}>
          {(id, d) => <TextInput id={id} aria-describedby={d} value={v.reference} onChange={f.set("reference")} />}
        </Field>
        {possibleDuplicate && (
          <label className="tone-warning flex items-start gap-2 rounded-2xl px-4 py-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={separate} onChange={(e) => setSeparate(e.target.checked)} />
            <span>{v.kind === "fuel" ? "Separate fill — this is not the one already recorded" : "Separate crossing — this is not the one already entered"}</span>
          </label>
        )}
      </div>
    </FormDialog>
  );
}

export default function CardsPage() {
  const tenant = useTenantKey();
  const can = useCan();
  const [type, setType] = useState<CardType | "all">("all");
  const [dialog, setDialog] = useState<"add" | "statement" | null>(null);
  const [moving, setMoving] = useState<CardItem | null>(null);
  const cards = useQuery({ queryKey: [tenant, "cards", "list", type], queryFn: () => api<Page<CardItem>>("/cards", { query: { type: type === "all" ? undefined : type, limit: 200 } }) });
  const flagged = useQuery({ queryKey: [tenant, "cards", "unmatched"], queryFn: () => api<Page<StatementLineItem>>("/card-statement-lines", { query: { unmatched: "true", limit: 50 } }) });
  const manage = can("fuel.approve");
  return (
    <>
      <PageHeader
        title="Fuel & FASTag cards"
        description="Link each card to its vehicle once. Statement lines then find their vehicle by card number and day."
        actions={
          manage && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDialog("statement")}>
                Enter statement line
              </Button>
              <Button onClick={() => setDialog("add")}>
                <Plus aria-hidden /> Add card
              </Button>
            </div>
          )
        }
      />
      <div className="mb-3 flex gap-2" role="group" aria-label="Card type">
        {(["all", ...CARD_TYPES] as const).map((t) => (
          <Button key={t} size="sm" variant={type === t ? "default" : "outline"} onClick={() => setType(t)}>
            {t === "all" ? "All" : CARD_TYPE_LABELS[t]}
          </Button>
        ))}
      </div>
      {cards.isError && !cards.data ? (
        <QueryError query={cards} what="Cards" />
      ) : cards.isLoading ? (
        <Skeleton className="h-40" />
      ) : !cards.data?.items.length ? (
        <div className="vms-card">
          <EmptyState icon={CreditCard} title="No cards yet" text="Add each fuel card and FASTag with the vehicle that holds it." />
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
          {cards.data.items.map((c) => (
            <div key={c.id} className="vms-card p-5">
              <p className="font-semibold">{c.number}</p>
              <p className="text-xs text-muted-foreground">
                {CARD_TYPE_LABELS[c.type]}
                {c.provider ? ` · ${c.provider}` : ""}
                {c.active ? "" : " · inactive"}
              </p>
              <p className="mt-3 text-sm">{c.vehicle ? `${c.vehicle.registrationNumber} since ${formatDate(c.heldSince)}` : "Not on a vehicle"}</p>
              {c.history.length > 1 && (
                <ul className="mt-2 text-xs text-muted-foreground">
                  {c.history.slice(1, 4).map((h) => (
                    <li key={`${h.vehicleId}-${h.from}`}>
                      {h.registrationNumber ?? "Another fleet"}: {formatDate(h.from)} to {formatDate(h.to)}
                    </li>
                  ))}
                </ul>
              )}
              {manage && (
                <Button className="mt-3" size="sm" variant="outline" onClick={() => setMoving(c)}>
                  Change vehicle
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {flagged.isError && !flagged.data ? (
        <div className="mt-6">
          <QueryError query={flagged} what="Statement lines without a vehicle" />
        </div>
      ) : flagged.isLoading ? (
        <Skeleton className="mt-6 h-24" />
      ) : flagged.data?.items.length ? (
        <Panel title="Statement lines without a vehicle" className="mt-6">
          <ul className="divide-y divide-border text-sm">
            {flagged.data.items.map((l) => (
              <li key={l.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {formatDate(l.date)} · {l.cardNumber} · {l.station}
                </span>
                <span className="text-muted-foreground">
                  {formatMoney(l.amount)} · {l.flag ? CARD_FLAG_LABELS[l.flag] : ""}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      {dialog === "add" && <CardForm onClose={() => setDialog(null)} />}
      {moving && <CardForm key={moving.id + moving.version} card={moving} onClose={() => setMoving(null)} />}
      {dialog === "statement" && <StatementForm onClose={() => setDialog(null)} />}
    </>
  );
}
