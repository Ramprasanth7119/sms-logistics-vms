"use client";

import { CheckCircle2, MessageSquarePlus, RotateCcw, ShieldCheck, UserRoundCheck } from "lucide-react";
import { useState } from "react";
import { NativeSelect } from "@/components/common/field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/auth/session";
import { useBreachResponses } from "@/lib/milk/decisions";
import { addStep, ASSIGNEES, assignee, RESPONSE_STATUS_LABEL, RESPONSE_STATUS_TONE, responseStatus, STEP_LABEL, type ResponseStep, type StepKind } from "@/lib/milk/response";
import { Facts, MilkDetail } from "./milk-detail";
import { dayTime, Pill } from "./milk-ui";

/** The status of a breach, as a pill. */
export function ResponsePill({ steps }: { steps: readonly ResponseStep[] | undefined }) {
  const status = responseStatus(steps);
  return <Pill tone={RESPONSE_STATUS_TONE[status]}>{RESPONSE_STATUS_LABEL[status]}</Pill>;
}

/**
 * The "Respond" button of a temperature or route breach, and its side panel: acknowledge, hand it to
 * a person, add notes, close and reopen, with the history. Kept in this browser only; it never changes
 * a trip or a reading, and nobody is called or messaged.
 */
export function BreachResponse({ breachKey, title, facts }: { breachKey: string; title: string; facts: [string, React.ReactNode][] }) {
  const me = useSession((s) => s.me);
  const [responses, setResponses] = useBreachResponses();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<string>(ASSIGNEES[0]);
  const [note, setNote] = useState("");
  const steps = responses[breachKey];
  const status = responseStatus(steps);
  const who = assignee(steps);

  const act = (kind: StepKind, text?: string) => {
    const next = addStep(steps, { kind, at: new Date().toISOString(), by: me?.user.name ?? "This browser", text });
    if (!next) return;
    setResponses(breachKey, next);
    if (kind === "note" || kind === "resolved") setNote("");
  };

  return (
    <>
      <Button size="xs" variant={status === "open" ? "default" : "outline"} onClick={() => setOpen(true)} aria-label={`Respond: ${title}`}>
        {status === "resolved" ? "History" : "Respond"}
      </Button>
      <MilkDetail open={open} onClose={() => setOpen(false)} title={title} description="What the office did about this breach. Kept in this browser only: nobody is called or messaged, and no record changes.">
        <div className="flex flex-wrap items-center gap-2">
          <ResponsePill steps={steps} />
          {who && status !== "resolved" && <span className="text-[0.8125rem] text-ink-2">with {who}</span>}
        </div>
        <Facts title="Breach" rows={facts} />

        {status === "resolved" ? (
          <Button variant="outline" size="sm" className="justify-self-start" onClick={() => act("reopened")}>
            <RotateCcw aria-hidden /> Reopen
          </Button>
        ) : (
          <div className="grid gap-3 rounded-xl bg-surface-inset p-4">
            {status === "open" && (
              <Button size="sm" className="justify-self-start" onClick={() => act("acknowledged")}>
                <ShieldCheck aria-hidden /> Acknowledge
              </Button>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid min-w-0 flex-1 basis-full gap-1.5 text-sm font-medium text-ink-2 sm:basis-0">
                Hand to
                <NativeSelect value={to} onChange={(e) => setTo(e.target.value)}>
                  {ASSIGNEES.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <Button size="sm" variant="outline" onClick={() => act("assigned", to)} disabled={who === to}>
                <UserRoundCheck aria-hidden /> Hand over
              </Button>
            </div>
            <label className="grid gap-1.5 text-sm font-medium text-ink-2">
              Note
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="For example: driver restarted the reefer at the toll plaza" maxLength={500} />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => act("note", note)} disabled={!note.trim()}>
                <MessageSquarePlus aria-hidden /> Add note
              </Button>
              <Button size="sm" variant="outline" onClick={() => act("resolved", note)}>
                <CheckCircle2 aria-hidden /> Close the breach
              </Button>
            </div>
          </div>
        )}

        <section aria-label="History">
          <h3 className="mb-2 text-sm font-semibold">History</h3>
          {steps?.length ? (
            <ol className="grid gap-2 border-l border-border pl-4">
              {[...steps].reverse().map((s, i) => (
                <li key={`${s.at}-${i}`} className="text-[0.8125rem]">
                  <p className="text-ink-3">
                    {dayTime(s.at)} · {s.by}
                  </p>
                  <p>
                    <b className="font-semibold">{STEP_LABEL[s.kind]}</b>
                    {s.text ? `: ${s.text}` : ""}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-[0.8125rem] text-ink-3">Nothing done yet.</p>
          )}
        </section>
      </MilkDetail>
    </>
  );
}
