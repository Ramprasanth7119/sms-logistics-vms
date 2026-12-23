"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ADVANCE_TYPE_LABELS,
  type AdvanceDetail,
  type AdvanceItem,
  type AdvanceSettlementItem,
  RECOVERY_MODE_LABELS,
  RECOVERY_MODES,
  SETTLEMENT_CATEGORIES,
  SETTLEMENT_CATEGORY_LABELS,
} from "@vms/contracts";
import { CheckCircle2, CircleDashed, Clock, Eye, Loader2, MessageCircleQuestion, Undo2, XCircle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Field, FormError, NativeSelect, TextInput } from "@/components/common/field";
import { FormRow } from "@/components/common/sheet-form";
import { StatusPill } from "@/components/common/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan } from "@/lib/auth/session";
import { localToday } from "@/lib/dates";
import { leftToSettle } from "@/lib/advance-balance";
import { formatDate, formatDateTime, formatMoney, formatMoneyExact } from "@/lib/format";
import { useFormState } from "@/lib/forms";
import { cn } from "@/lib/utils";
import { ADVANCE_STATUS, payeeName, useInvalidateAdvances } from "./advance-ui";
import { useAttemptKey } from "@/lib/use-attempt-key";

/**
 * One advance in full: how much was paid, settled, returned and is still outstanding, every
 * settlement, and the history from the audit log. Used by the office (Advances → open a row) and
 * by the payee on their own account page ("own"), where only their own actions are offered.
 */

export const BALANCE_STATE = {
  open: { label: "Outstanding", icon: Clock, cls: "tone-warning" },
  partly_settled: { label: "Part settled", icon: CircleDashed, cls: "tone-moving" },
  settled: { label: "Settled", icon: CheckCircle2, cls: "tone-good" },
  untracked: { label: "No settlement needed", icon: CheckCircle2, cls: "tone-neutral" },
};

const SETTLEMENT_STATUS = {
  submitted: { label: "Waiting for accounts", icon: Clock, cls: "tone-warning" },
  approved: { label: "Approved", icon: CheckCircle2, cls: "tone-good" },
  rejected: { label: "Not accepted", icon: XCircle, cls: "tone-critical" },
};

/** Status after payment: the balance state; before it, the request status. */
export function AdvanceStatePill({ a, className }: { a: AdvanceItem; className?: string }) {
  if (a.status === "paid" && a.balance?.tracked) return <StatusPill styles={BALANCE_STATE} value={a.balance.state} className={className} />;
  return <StatusPill styles={ADVANCE_STATUS} value={a.status} className={className} />;
}

export function settlementText(x: Pick<AdvanceSettlementItem, "kind" | "category" | "mode">): string {
  return x.kind === "recovery" ? (x.mode ? RECOVERY_MODE_LABELS[x.mode] : "Recovered") : `Spent on ${x.category ? SETTLEMENT_CATEGORY_LABELS[x.category].toLowerCase() : "other"}`;
}

/** Paid · settled · returned · outstanding, in one line of figures. */
export function BalanceFigures({ a, className }: { a: AdvanceItem; className?: string }) {
  const b = a.balance;
  const cells: [string, string, string?][] = !b
    ? [["Requested", a.amount]]
    : !b.tracked
      ? [["Paid", a.amount]]
      : [
          ["Paid", a.amount],
          ["Settled", b.settled],
          ["Returned", b.recovered],
          ["Outstanding", b.outstanding, Number(b.outstanding) > 0 ? "text-status-warning" : "text-status-good"],
        ];
  return (
    <dl className={cn("grid gap-2", cells.length > 2 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-1", className)}>
      {cells.map(([k, v, cls]) => (
        <div key={k} className="rounded-2xl bg-surface-inset px-4 py-3">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className={cn("text-base font-semibold num", cls)}>{formatMoney(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Facts({ a }: { a: AdvanceItem }) {
  const rows: [string, React.ReactNode][] = [
    ["Reference", <span key="c">{a.code}</span>],
    ["Type", ADVANCE_TYPE_LABELS[a.type]],
    ["Date", formatDate(a.requestDate)],
    ["Vehicle", a.vehicle?.registrationNumber ?? "—"],
    ["Trip", a.trip?.code ?? "—"],
  ];
  if (a.status === "paid") {
    rows.push(["Paid on", formatDate(a.paidOn)], ["Paid by", a.paymentMode === "upi" ? "UPI" : a.paymentMode === "cash" ? "Cash" : "Bank transfer"], ["Payment ref.", a.paymentReference ?? "—"]);
    rows.push(["Receipt", a.acknowledgedAt ? `Acknowledged ${formatDateTime(a.acknowledgedAt)}` : "Not acknowledged yet"]);
  }
  if (a.rejectReason) rows.push(["Reason", a.rejectReason]);
  if (a.narration) rows.push(["Note", a.narration]);
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function SettlementList({
  items,
  onApprove,
  onReject,
  busyId,
}: {
  items: AdvanceSettlementItem[];
  onApprove?: (x: AdvanceSettlementItem) => void;
  onReject?: (x: AdvanceSettlementItem) => void;
  busyId?: string | null;
}) {
  if (!items.length) return <p className="text-sm text-muted-foreground">Nothing settled yet.</p>;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl bg-surface-inset">
      {items.map((x) => (
        <li key={x.id} className="grid gap-1 px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">{settlementText(x)}</p>
              <p className="text-xs text-muted-foreground">
                {[formatDate(x.date), x.reference, x.byRecipient ? "from the driver" : x.submittedBy].filter(Boolean).join(" · ")}
              </p>
              {x.note && <p className="text-xs text-muted-foreground">{x.note}</p>}
              {x.rejectReason && <p className="text-xs text-status-critical">{x.rejectReason}</p>}
            </div>
            <p className={cn("shrink-0 font-semibold num", x.status === "rejected" && "text-muted-foreground line-through")}>{formatMoney(x.amount)}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusPill styles={SETTLEMENT_STATUS} value={x.status} />
            {x.status === "submitted" && onApprove && onReject && (
              <span className="flex gap-1.5">
                <Button size="sm" disabled={busyId === x.id} onClick={() => onApprove(x)}>
                  Approve
                </Button>
                <Button size="sm" variant="ghost" disabled={busyId === x.id} onClick={() => onReject(x)}>
                  Not accepted
                </Button>
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function History({ items }: { items: AdvanceDetail["history"] }) {
  return (
    <ol className="grid gap-2.5 border-l border-border pl-4">
      {items.map((h, i) => (
        <li key={`${h.at}-${i}`} className="relative">
          <span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-card bg-primary" aria-hidden />
          <p className="text-sm font-medium">{h.label}</p>
          <p className="text-xs text-muted-foreground">{[formatDateTime(h.at), h.actor, h.detail].filter(Boolean).join(" · ")}</p>
        </li>
      ))}
    </ol>
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Record a settlement (spent on …) or, for accounts, money that came back. */
export function SettlementDialog({
  advance,
  kind,
  path,
  onClose,
  onSaved,
}: {
  advance: AdvanceItem;
  kind: "expense" | "recovery";
  /** POST target: the office route or the payee's own. */
  path: string;
  onClose: () => void;
  onSaved: (d: AdvanceDetail) => void;
}) {
  const can = useCan();
  const left = leftToSettle(advance.balance);
  const f = useFormState({ amount: kind === "recovery" ? String(left || "") : "", category: "diesel", mode: "cash", reference: "", date: localToday(), note: "" });
  const attempt = useAttemptKey();
  const save = useMutation({
    mutationFn: () =>
      api<AdvanceDetail>(path, {
        method: "POST",
        body: {
          kind,
          amount: Number(f.values.amount),
          ...(kind === "expense" ? { category: f.values.category } : { mode: f.values.mode }),
          reference: f.values.reference.trim() || undefined,
          date: f.values.date,
          note: f.values.note.trim() || undefined,
        },
        idempotencyKey: attempt.get(),
      }),
    onSuccess: (d) => {
      attempt.settle();
      toast.success(kind === "recovery" ? `${formatMoney(f.values.amount)} recorded as returned` : `${formatMoney(f.values.amount)} settlement saved`);
      onSaved(d);
      onClose();
    },
    onError: (err) => {
      attempt.settle(err);
      f.fail(err);
    },
  });
  const amount = Number(f.values.amount);
  const tooMuch = !!f.values.amount && amount > left;
  const needsRef = kind === "recovery" && (f.values.mode === "bank_transfer" || f.values.mode === "upi");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{kind === "recovery" ? "Money returned" : "Settle part of the advance"}</DialogTitle>
          <DialogDescription>
            {advance.code} · {formatMoneyExact(String(left))} left to settle
            {Number(advance.balance?.pending ?? 0) > 0 ? ` (${formatMoney(advance.balance!.pending)} waiting for accounts)` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {f.formError && (
            <FormError>
              {f.formError}
            </FormError>
          )}
          <FormRow>
            <Field label="Amount (₹)" error={f.errors.amount ?? (tooMuch ? `At most ${formatMoneyExact(String(left))}` : undefined)}>
              {(id) => <TextInput id={id} autoFocus inputMode="decimal" value={f.values.amount} onChange={f.set("amount")} aria-invalid={tooMuch || undefined} />}
            </Field>
            {kind === "expense" ? (
              <Field label="Spent on" error={f.errors.category}>
                {(id) => (
                  <NativeSelect id={id} value={f.values.category} onChange={f.set("category")}>
                    {SETTLEMENT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {SETTLEMENT_CATEGORY_LABELS[c]}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
            ) : (
              <Field label="How" error={f.errors.mode}>
                {(id) => (
                  <NativeSelect id={id} value={f.values.mode} onChange={f.set("mode")}>
                    {RECOVERY_MODES.filter((m) => m !== "advance_deduction" && (m !== "write_off" || can("tenant.settings.update"))).map((m) => (
                      <option key={m} value={m}>
                        {RECOVERY_MODE_LABELS[m]}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
            )}
          </FormRow>
          <FormRow>
            <Field label="Date" error={f.errors.date}>
              {(id) => <TextInput id={id} type="date" min={advance.paidOn ?? undefined} max={localToday()} value={f.values.date} onChange={f.set("date")} />}
            </Field>
            <Field label={needsRef ? "UTR / reference" : "Bill / reference (optional)"} error={f.errors.reference}>
              {(id) => <TextInput id={id} value={f.values.reference} onChange={f.set("reference")} />}
            </Field>
          </FormRow>
          <Field label={f.values.mode === "write_off" && kind === "recovery" ? "Reason for the write-off (required)" : "Note (optional)"} error={f.errors.note}>
            {(id) => <TextInput id={id} value={f.values.note} onChange={f.set("note")} placeholder={kind === "expense" ? "e.g. Krishnagiri toll, hamali at Salem" : undefined} />}
          </Field>
          {kind === "recovery" && (
            <p className="text-xs text-muted-foreground">
              {f.values.mode === "write_off"
                ? "A write-off closes the balance as a company loss. It is recorded with your name and the reason below, and shows as a loss in reports."
                : f.values.mode === "salary_deduction"
                ? "A salary deduction settles the balance without a new expense entry: the lower salary payment already shows it."
                : "Money back lowers the driver expense of this advance (same trip and vehicle) in Expenses & income."}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !amount || tooMuch || (kind === "recovery" && f.values.mode === "write_off" && f.values.note.trim().length < 5) || (needsRef && f.values.reference.trim().length < 4)}>
              {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
              {kind === "recovery" ? "Record return" : "Save settlement"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A short text answer (reject reason, query, reply). */
function TextDialog({
  title,
  description,
  label,
  submitLabel,
  min = 3,
  busy,
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  label: string;
  submitLabel: string;
  min?: number;
  busy: boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Field label={label}>{(id) => <TextInput id={id} autoFocus value={text} onChange={(e) => setText(e.target.value)} />}</Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || text.trim().length < min} onClick={() => onSubmit(text.trim())}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The detail body. `own`: the payee's view (acknowledge, query, settle); otherwise the office's. */
export function AdvanceDetailBody({
  detail,
  mode,
  onChange,
  onPay,
  readOnly,
}: {
  detail: AdvanceDetail;
  mode: "office" | "own";
  onChange: (d: AdvanceDetail) => void;
  onPay?: (a: AdvanceItem) => void;
  /** Office preview of the payee's view: nothing can be done from it. */
  readOnly?: boolean;
}) {
  const can = useCan();
  const a = detail.advance;
  const base = mode === "own" ? `/account/advances/${a.id}` : `/advances/${a.id}`;
  const [settling, setSettling] = useState<"expense" | "recovery" | null>(null);
  const [asking, setAsking] = useState<"query" | "reply" | { reject: AdvanceSettlementItem } | null>(null);
  const payer = mode === "office" && can("advance.pay");
  const left = leftToSettle(a.balance);
  const canSettle = a.status === "paid" && !!a.balance?.tracked && left > 0 && (mode === "own" || payer || can("advance.request"));
  const act = useMutation({
    mutationFn: (x: { path: string; body?: unknown }) => api<AdvanceDetail>(x.path, { method: "POST", body: x.body ?? {} }),
    onSuccess: (d) => {
      onChange(d);
      setAsking(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const openQuery = a.query && !a.query.resolvedAt;

  return (
    <div className="grid gap-5">
      <BalanceFigures a={a} />
      {a.status === "paid" && !a.balance?.tracked && <p className="text-xs text-muted-foreground">This advance needs no settlement (its type is not settled, or it was paid before settlement tracking started).</p>}
      {Number(a.balance?.pending ?? 0) > 0 && (
        <p className="tone-warning rounded-2xl px-4 py-3 text-sm">{formatMoney(a.balance!.pending)} submitted, waiting for accounts to approve.</p>
      )}

      <div className={cn("flex flex-wrap gap-2", readOnly && "hidden")}>
        {mode === "office" && a.status === "requested" && payer && onPay && <Button onClick={() => onPay(a)}>Record payment</Button>}
        {mode === "own" && a.status === "paid" && !a.acknowledgedAt && (
          <Button disabled={act.isPending} onClick={() => act.mutate({ path: `${base}/acknowledge` })}>
            <CheckCircle2 aria-hidden /> I received this
          </Button>
        )}
        {canSettle && (
          <Button variant={mode === "own" && !a.acknowledgedAt ? "outline" : "default"} onClick={() => setSettling("expense")}>
            Settle part
          </Button>
        )}
        {payer && canSettle && (
          <Button variant="outline" onClick={() => setSettling("recovery")}>
            <Undo2 aria-hidden /> Money returned
          </Button>
        )}
        {mode === "own" && !openQuery && (a.status === "paid" || a.status === "requested") && (
          <Button variant="ghost" onClick={() => setAsking("query")}>
            <MessageCircleQuestion aria-hidden /> Something wrong?
          </Button>
        )}
      </div>

      {a.query && (
        <div className={cn("grid gap-1 rounded-2xl bg-surface-inset px-4 py-3 text-sm", openQuery && "border-l-4 border-status-warning")}>
          <p className="font-medium">{mode === "own" ? "Your query" : "Query from the driver"}</p>
          <p>{a.query.text}</p>
          <p className="text-xs text-muted-foreground">{formatDateTime(a.query.raisedAt)}</p>
          {a.query.reply ? (
            <p className="mt-1 border-t border-border pt-1.5">
              <span className="font-medium">Reply: </span>
              {a.query.reply}
            </p>
          ) : !readOnly && mode === "office" && (payer || can("advance.request")) ? (
            <Button size="sm" className="mt-1 justify-self-start" onClick={() => setAsking("reply")}>
              Reply
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">The office will reply here.</p>
          )}
        </div>
      )}

      <Section title="Details">
        <Facts a={a} />
      </Section>

      {(a.balance?.tracked || detail.settlements.length > 0) && (
        <Section title="Settlements and returns">
          <SettlementList
            items={detail.settlements}
            busyId={act.isPending ? ((act.variables?.path.match(/settlements\/([^/]+)/)?.[1] as string | undefined) ?? null) : null}
            onApprove={payer && !readOnly ? (x) => act.mutate({ path: `/advances/settlements/${x.id}/approve`, body: { version: x.version } }) : undefined}
            onReject={payer && !readOnly ? (x) => setAsking({ reject: x }) : undefined}
          />
        </Section>
      )}

      <Section title="History">
        <History items={detail.history} />
      </Section>

      {settling && (
        <SettlementDialog advance={a} kind={settling} path={`${base}/settlements`} onClose={() => setSettling(null)} onSaved={onChange} />
      )}
      {asking === "query" && (
        <TextDialog
          title="Something wrong with this advance?"
          description="Tell the office what is wrong (amount, not received…). The record is not changed until they check it."
          label="What is wrong"
          submitLabel="Send to office"
          busy={act.isPending}
          onClose={() => setAsking(null)}
          onSubmit={(text) => act.mutate({ path: `${base}/query`, body: { text } })}
        />
      )}
      {asking === "reply" && (
        <TextDialog
          title="Reply to the driver"
          description={a.query?.text ?? ""}
          label="Reply"
          submitLabel="Send reply"
          min={2}
          busy={act.isPending}
          onClose={() => setAsking(null)}
          onSubmit={(reply) => act.mutate({ path: `/advances/${a.id}/query/resolve`, body: { reply, version: a.version } })}
        />
      )}
      {asking && typeof asking === "object" && (
        <TextDialog
          title={`Not accept ${formatMoney(asking.reject.amount)}?`}
          description={`${settlementText(asking.reject)} on ${a.code}. The driver sees the reason.`}
          label="Reason"
          submitLabel="Not accepted"
          busy={act.isPending}
          onClose={() => setAsking(null)}
          onSubmit={(reason) => act.mutate({ path: `/advances/settlements/${asking.reject.id}/reject`, body: { version: asking.reject.version, reason } })}
        />
      )}
    </div>
  );
}

/** Office: an advance opened from the list. */
export function AdvanceDetailSheet({ advanceId, onClose, onPay }: { advanceId: string; onClose: () => void; onPay: (a: AdvanceItem) => void }) {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  const invalidate = useInvalidateAdvances();
  const key = [tenant, "advances", "detail", advanceId];
  const q = useQuery({ queryKey: key, queryFn: () => api<AdvanceDetail>(`/advances/${advanceId}/detail`) });
  const a = q.data?.advance;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b border-border pb-4">
          <SheetTitle>{a ? `${formatMoney(a.amount)} to ${payeeName(a)}` : "Advance"}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {a && (
              <>
                <span>{a.code}</span>
                <AdvanceStatePill a={a} />
                {a.driver && (
                  <Link href={`/account?driver=${a.driver.id}`} className="inline-flex items-center gap-1 text-[0.8125rem] font-medium text-foreground underline decoration-line-strong underline-offset-2 hover:decoration-current">
                    <Eye className="size-3.5" aria-hidden /> Driver&apos;s view
                  </Link>
                )}
              </>
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {q.isLoading ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" aria-label="Loading" />
          ) : q.isError ? (
            <p className="text-sm text-status-critical">{errorMessage(q.error)}</p>
          ) : (
            q.data && (
              <AdvanceDetailBody
                detail={q.data}
                mode="office"
                onPay={onPay}
                onChange={(d) => {
                  // Show the server's answer at once; the list, totals and board refresh behind it.
                  qc.setQueryData(key, d);
                  invalidate();
                }}
              />
            )
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
