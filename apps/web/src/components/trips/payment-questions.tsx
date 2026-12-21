"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Page, type PaymentQuestion, PAYMENT_QUESTION_MAX_TRIPS } from "@vms/contracts";
import { Loader2, MessageCircleQuestion } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/common/field";
import { Skeleton } from "@/components/common/page";
import { QueryError } from "@/components/common/query-error";
import { PaymentPill } from "@/components/trips/trip-finance";
import { timeAgo } from "@/components/trips/trip-ui";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";

// Admin asks finance why trips are not paid yet; finance replies once. Both hear of it in the bell.

/** Office and finance logins of the whole company (the server refuses everyone else). */
export function useSeesPaymentQuestions(): boolean {
  const can = useCan();
  return useSession((s) => s.me?.membership?.scopeType === "tenant") && can("finance.read");
}
/** Asking is for the office: finance is the one who answers. */
export function useCanAskFinance(): boolean {
  const sees = useSeesPaymentQuestions();
  return useSession((s) => s.me?.membership?.roleKey !== "finance_manager") && sees;
}

function useRefreshQuestions() {
  const tenant = useTenantKey();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: [tenant, "payment-questions"] });
    void qc.invalidateQueries({ queryKey: [tenant, "trips"] });
  };
}

const trips = (n: number) => `${n} ${n === 1 ? "trip" : "trips"}`;

/** Foot of the payments sidebar once trips are ticked: the message and the send button. */
export function AskFinance({ tripIds, onDone }: { tripIds: string[]; onDone: () => void }) {
  const refresh = useRefreshQuestions();
  const [message, setMessage] = useState("Why is this payment pending?");
  const tooMany = tripIds.length > PAYMENT_QUESTION_MAX_TRIPS;
  const m = useMutation({
    mutationFn: () => api<PaymentQuestion>("/payment-questions", { method: "POST", body: { tripIds, message: message.trim() }, online: true }),
    onSuccess: () => {
      refresh();
      toast.success("Sent to finance. The reply comes to your bell.");
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        m.mutate();
      }}
    >
      <Field label="Message to finance" error={tooMany ? `Choose ${PAYMENT_QUESTION_MAX_TRIPS} trips or fewer.` : undefined}>
        {(id, d) => <Textarea id={id} aria-describedby={d} value={message} maxLength={500} onChange={(e) => setMessage(e.target.value)} className="min-h-16" />}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={m.isPending || tooMany || !message.trim()}>
          {m.isPending && <Loader2 className="animate-spin" aria-hidden />} Ask finance about {trips(tripIds.length)}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The question named in the address (?question=…, from the bell), over whatever page shows it. */
export function PaymentQuestionFromUrl() {
  const id = useSearchParams().get("question");
  const open = useOpenQuestion();
  return useSeesPaymentQuestions() ? <PaymentQuestionSheet id={id} onClose={() => open(null)} /> : null;
}

/** Opens or closes a question on the current page by its address, so the bell and Back work. */
function useOpenQuestion() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("question", id);
    else next.delete("question");
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
}

export function PaymentQuestionSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  // Keep the last question while the sheet slides out.
  const [shown, setShown] = useState(id);
  if (id && id !== shown) setShown(id);
  return (
    <Sheet open={id !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex flex-col gap-0 p-0 data-[side=right]:w-[92vw] sm:max-w-md">
        {shown && <QuestionBody key={shown} id={shown} />}
      </SheetContent>
    </Sheet>
  );
}

function QuestionBody({ id }: { id: string }) {
  const tenant = useTenantKey();
  const can = useCan();
  const me = useSession((s) => s.me?.user.id);
  const refresh = useRefreshQuestions();
  const [reply, setReply] = useState("");
  const query = useQuery({ queryKey: [tenant, "payment-questions", id], queryFn: () => api<PaymentQuestion>(`/payment-questions/${id}`) });
  const m = useMutation({
    mutationFn: () => api<PaymentQuestion>(`/payment-questions/${id}/reply`, { method: "POST", body: { reply: reply.trim() }, online: true }),
    onSuccess: () => {
      refresh();
      toast.success("Reply sent.");
    },
    onError: (e) => {
      refresh();
      toast.error(errorMessage(e));
    },
  });
  const q = query.data;
  const canReply = q?.status === "open" && can("invoice.manage") && q.askedBy.id !== me;
  return (
    <>
      <SheetHeader>
        <SheetTitle>Payment question</SheetTitle>
        <SheetDescription>{q ? `${trips(q.trips.length)} · ${q.status === "open" ? "waiting for finance" : "answered"}` : "Loading"}</SheetDescription>
      </SheetHeader>
      <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-6 py-3">
        {query.isError && !q ? (
          <QueryError query={query} what="Question" card={false} />
        ) : !q ? (
          <Skeleton className="h-60 rounded-xl" />
        ) : (
          <>
            <Said name={q.askedBy.name} at={q.askedAt} text={q.message} />
            {q.reply !== null && q.repliedBy && q.repliedAt && <Said name={q.repliedBy.name} at={q.repliedAt} text={q.reply} />}
            <ul className="-mx-3 grid gap-1" aria-label="Trips in this question">
              {q.trips.map((t) => (
                <li key={t.id}>
                  <Link href={`/trips/view?id=${t.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-2xl px-3 py-3 text-sm transition-colors hover:bg-surface-inset">
                    <span className="font-medium">{t.code}</span>
                    <span className="text-right font-medium tabular-nums">{t.incomeAmount === null ? <span className="font-normal text-ink-3">No freight</span> : formatMoney(t.incomeAmount)}</span>
                    <span className="min-w-0 break-words text-[0.8125rem] text-ink-3">{t.customer ?? "No client"}</span>
                    <PaymentPill billing={t.billing} className="justify-self-end" />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {canReply && (
        <form
          className="grid gap-3 border-t border-border px-6 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate();
          }}
        >
          <Field label="Your reply" hint="To bill a trip or mark it paid, open the trip.">
            {(fid, d) => <Textarea id={fid} aria-describedby={d} value={reply} maxLength={500} onChange={(e) => setReply(e.target.value)} className="min-h-16" />}
          </Field>
          <Button type="submit" className="w-fit" disabled={m.isPending || !reply.trim()}>
            {m.isPending && <Loader2 className="animate-spin" aria-hidden />} Send reply
          </Button>
        </form>
      )}
    </>
  );
}

function Said({ name, at, text }: { name: string; at: string; text: string }) {
  return (
    <div className="rounded-2xl bg-surface-inset px-4 py-3 text-sm">
      <p className="text-[0.8125rem] text-ink-3">
        {name} · {timeAgo(at)}
      </p>
      <p className="mt-1 break-words whitespace-pre-line">{text}</p>
    </div>
  );
}

/** Questions still waiting for a reply, above the payments list. */
export function OpenPaymentQuestions() {
  const tenant = useTenantKey();
  const sees = useSeesPaymentQuestions();
  const open = useOpenQuestion();
  const q = useQuery({ queryKey: [tenant, "payment-questions", "open"], queryFn: () => api<Page<PaymentQuestion>>("/payment-questions", { query: { status: "open", limit: 20 } }), enabled: sees, refetchInterval: 120_000 });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section className="vms-card mb-4 p-2 sm:p-3" aria-labelledby="payment-questions-title">
      <h2 id="payment-questions-title" className="px-4 py-2 text-sm font-medium">
        Waiting for a reply from finance
      </h2>
      <ul className="grid gap-1">
        {items.map((x) => (
          <li key={x.id}>
            <button type="button" onClick={() => open(x.id)} className="flex w-full items-start gap-3 rounded-2xl px-4 py-3 text-left text-sm transition-colors hover:bg-surface-inset">
              <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block break-words">{x.message}</span>
                <span className="block text-[0.8125rem] text-ink-3">
                  {x.askedBy.name} · {x.trips.length === 1 ? x.trips[0]!.code : trips(x.trips.length)} · {timeAgo(x.askedAt)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** On a trip's payment panel: the latest question about it and its reply. */
export function TripPaymentQuestion({ tripId }: { tripId: string }) {
  const tenant = useTenantKey();
  const sees = useSeesPaymentQuestions();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: [tenant, "payment-questions", "trip", tripId], queryFn: () => api<Page<PaymentQuestion>>("/payment-questions", { query: { tripId, limit: 1 } }), enabled: sees });
  const last = q.data?.items[0];
  if (!last) return null;
  return (
    <div className="grid gap-1 rounded-2xl bg-surface-inset px-4 py-3">
      <p className="break-words">
        {last.askedBy.name}: {last.message}
      </p>
      <p className="break-words text-muted-foreground">{last.reply === null ? "Waiting for finance to reply" : `${last.repliedBy?.name}: ${last.reply}`}</p>
      <button type="button" className="w-fit text-sm font-medium underline underline-offset-4" onClick={() => setOpen(true)}>
        Open question
      </button>
      <PaymentQuestionSheet id={open ? last.id : null} onClose={() => setOpen(false)} />
    </div>
  );
}
