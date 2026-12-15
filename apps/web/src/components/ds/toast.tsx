"use client";

/*
 * The one way to show a toast on the design system. Screens call a verb for what happened (done,
 * failed, running, saved, note, warning, copied), never sileo itself, so every toast has the same
 * voice, timing and look. Ported from the billing app's toast layer (packages/ui toast.tsx), on
 * sileo's dynamic-island toast (MIT).
 *
 * One toast is on screen at a time and the rest wait their turn; "View all +N" sits beside it while
 * more wait, and the bell opens the session's list. A failure stays until it is closed. The toast is
 * the page turned over: ink on the light page, paper on the dark one.
 */

import * as React from "react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { sileo, Toaster as SileoToaster, type SileoButton, type SileoOptions, type SileoPosition } from "sileo";
import { Bell, Check, Info, LoaderCircle, OctagonAlert, TriangleAlert, Undo2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button, IconButton, Sheet, useAppDark } from "./primitives";

const DONE_MS = 8000;
const JOURNEY_MS = 10_000;
const SAVED_MS = 4000;
const UNDO_MS = 8000;
const SMALL_MS = 3000;
const NOTE_MS = 4000;
const WARNING_MS = 8000;
// sileo's exit takes 600ms; the next toast comes in once it has gone.
const GAP_MS = 650;
// A failure waits to be closed, unless more is waiting: then it steps aside after this long.
const STEP_ASIDE_MS = 5000;
// Beyond this many waiting, the oldest that is not a failure goes.
const MAX_WAITING = 20;
const MAX_LISTED = 50;

export type ToastKind = "done" | "saved" | "failed" | "warning" | "note" | "undo" | "running";
export type ToastPage = "auto" | "light" | "dark";
export type { SileoPosition as ToastPosition };

/* ----------------------------------------------------------------- badges */

export function ToastIcon({ kind, icon }: { kind: ToastKind; icon?: React.ReactNode }) {
  if (icon) return <>{icon}</>;
  const p = { "aria-hidden": true, className: "ds-toast-glyph", strokeWidth: 2.5 } as const;
  switch (kind) {
    case "failed":
      return <OctagonAlert {...p} />;
    case "warning":
      return <TriangleAlert {...p} />;
    case "note":
      return <Info {...p} />;
    case "undo":
      return <Undo2 {...p} />;
    case "running":
      return <LoaderCircle {...p} className="ds-toast-glyph ds-toast-spin" />;
    case "done":
    case "saved":
      return <Check {...p} strokeWidth={3} />;
  }
}

/** A finished trip's way from loaded to delivered, in the toast's body. */
export interface Journey {
  /** The lane: "MRF Tiruvottiyur → Guntur". */
  subject: string;
  /** What it was: "Trip TR-2412 · TN36CA2087". */
  kind: string;
  from: string;
  to: string;
  /** How long it took, in words. */
  took: string;
  /** One figure about the result: "412 km". */
  chip: string;
  lead?: React.ReactNode;
}

function JourneyBody({ journey }: { journey: Journey }) {
  return (
    <div className="ds-toast-journey">
      <span className="ds-toast-journey-subject">
        <b>{journey.subject}</b>
        <small>{journey.kind}</small>
      </span>
      <div className="ds-toast-journey-row">
        <span>
          <small>Loaded</small>
          <b>{journey.from}</b>
        </span>
        <span className="ds-toast-journey-mid">
          <i data-toast-track="" aria-hidden="true" />
          <small>{journey.took}</small>
        </span>
        <span className="ds-toast-journey-end">
          <small>Delivered</small>
          <b>{journey.to}</b>
        </span>
      </div>
      <div className="ds-toast-journey-foot">
        <small>{journey.lead}</small>
        <span>{journey.chip}</span>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- queue */

/*
 * sileo keeps every toast under one id unless given its own, so a second toast replaced the first
 * before anyone read it. Each toast has its own id and comes in only when the one before has left;
 * sileo still times each one (and pauses while it is hovered), and the Toaster tells the queue when
 * it leaves.
 */
interface Waiting {
  show: (id: string, record: ToastEntry) => void;
  /** A failure: it stays until closed, `clear` keeps it, and the cap never drops it. */
  sticky: boolean;
  record?: ToastEntry;
}

/** The list behind "View all" and the bell: this session's toasts, newest first, in memory only. */
export interface ToastEntry {
  id: string;
  kind: ToastKind;
  title: string;
  text: string | undefined;
  at: number;
  state: "waiting" | "showing" | "gone";
  read: boolean;
  action: { label: string; run: () => void; closesList: boolean } | undefined;
}

interface Log {
  kind: ToastKind;
  title: string;
  text?: string | undefined;
  action?: ToastEntry["action"];
}

const listed: ToastEntry[] = [];
const waiting: Waiting[] = [];
let entrySeq = 0;
let listOpen = false;
let current: { id: string; sticky: boolean; seen: boolean; record?: ToastEntry } | null = null;
let seq = 0;
let gap: ReturnType<typeof setTimeout> | undefined;
let stepAside: ReturnType<typeof setTimeout> | undefined;
let position: SileoPosition = "bottom-right";
let page: ToastPage = "auto";

export interface ToastState {
  showing: boolean;
  waiting: number;
  entries: readonly ToastEntry[];
  /** Not yet seen in the list (the bell's count). */
  unread: number;
  /** Unread other than the toast on screen (the chip's "+N"). */
  others: number;
  open: boolean;
  position: SileoPosition;
  page: ToastPage;
}

const EMPTY: ToastState = { showing: false, waiting: 0, entries: [], unread: 0, others: 0, open: false, position, page };
const listeners = new Set<() => void>();
let state: ToastState = EMPTY;

function emit() {
  const unread = listed.filter((e) => !e.read).length;
  state = {
    showing: current !== null,
    waiting: waiting.length,
    entries: listed.map((e) => ({ ...e })),
    unread,
    others: unread - (current?.record && !current.record.read ? 1 : 0),
    open: listOpen,
    position,
    page,
  };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useToasts(): ToastState {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

function gone(record: ToastEntry | undefined) {
  if (record) record.state = "gone";
}

/** A failure on screen with others waiting behind it steps aside after a few seconds. */
function nudge() {
  clearTimeout(stepAside);
  if (current?.sticky && waiting.length) {
    const id = current.id;
    stepAside = setTimeout(() => sileo.dismiss(id), STEP_ASIDE_MS);
  }
}

function pump() {
  const next = current || gap !== undefined ? undefined : waiting.shift();
  if (next?.record) {
    seq += 1;
    const id = `ds-toast-${seq}`;
    current = { id, sticky: next.sticky, seen: false, record: next.record };
    next.record.state = "showing";
    next.show(id, next.record);
    nudge();
  }
  emit();
}

function enqueue(entry: Waiting, log: Log): Waiting {
  if (waiting.length >= MAX_WAITING) {
    const oldest = waiting.findIndex((w) => !w.sticky);
    if (oldest >= 0) gone(waiting.splice(oldest, 1)[0]?.record);
  }
  entrySeq += 1;
  const record: ToastEntry = {
    id: `entry-${entrySeq}`,
    kind: log.kind,
    title: log.title,
    text: log.text,
    at: Date.now(),
    state: "waiting",
    read: listOpen,
    action: log.action,
  };
  listed.unshift(record);
  // Over the limit, the oldest line whose toast has gone leaves; a waiting or showing one never does.
  while (listed.length > MAX_LISTED) {
    let oldestGone = -1;
    for (let i = listed.length - 1; i >= 0; i -= 1) {
      if (listed[i]?.state === "gone") {
        oldestGone = i;
        break;
      }
    }
    if (oldestGone < 0) break;
    listed.splice(oldestGone, 1);
  }
  entry.record = record;
  waiting.push(entry);
  if (current) {
    nudge();
    emit();
  } else pump();
  return entry;
}

/** The current toast left by hand: the next one comes in at once, without the usual pause. */
function vacate() {
  gone(current?.record);
  current = null;
  clearTimeout(stepAside);
  clearTimeout(gap);
  gap = undefined;
  pump();
}

export function closeToast(id: string) {
  sileo.dismiss(id);
  if (current?.id === id) vacate();
}

/**
 * The Toaster reports what is on screen after each change. Once the current toast has been seen
 * and is gone (timed out, closed or dismissed), the next one comes in after sileo's exit.
 */
function toastPresence(present: boolean) {
  if (!current) return;
  if (present) {
    current.seen = true;
    return;
  }
  if (!current.seen) return;
  gone(current.record);
  current = null;
  clearTimeout(stepAside);
  gap = setTimeout(() => {
    gap = undefined;
    pump();
  }, GAP_MS);
  emit();
}

export function openToastList() {
  listOpen = true;
  for (const e of listed) e.read = true;
  emit();
}

export function closeToastList() {
  listOpen = false;
  emit();
}

function removeEntry(entryId: string) {
  const record = listed.find((e) => e.id === entryId);
  if (!record) return;
  listed.splice(listed.indexOf(record), 1);
  if (record.state === "waiting") {
    const i = waiting.findIndex((w) => w.record === record);
    if (i >= 0) waiting.splice(i, 1);
  }
  if (record.state === "showing" && current) closeToast(current.id);
  emit();
}

/** Where toasts come in; the toast on screen moves with it. */
export function setToastPosition(next: SileoPosition) {
  position = next;
  emit();
}

/** The page the toast is read against: "auto" follows the app's own light or dark theme. */
export function setToastPage(next: ToastPage) {
  page = next;
  emit();
}

/* ------------------------------------------------------------ the heading */

/** sileo reads a toast's own id from its options (its types leave it out). */
type DrawOptions = { [K in keyof SileoOptions]?: SileoOptions[K] | undefined };
const withId = (id: string, options: DrawOptions) => Object.assign({ id }, options) as SileoOptions;

/*
 * A control inside the toast, which is itself sileo's button: it must not start sileo's swipe
 * (pointer capture would take its click) or reach the toast.
 */
function press(act: (el: HTMLElement) => void) {
  const stop = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return {
    role: "button" as const,
    tabIndex: 0,
    onPointerDown: (e: React.SyntheticEvent) => e.stopPropagation(),
    onClick: (e: React.SyntheticEvent<HTMLElement>) => {
      stop(e);
      act(e.currentTarget);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      stop(e);
      act(e.currentTarget);
    },
  };
}

/** The title and a close mark at the pill's right end; closing slides this toast away on its own. */
function ToastHead({ id, title, closable }: { id: string; title: string; closable: boolean }) {
  const close = (el: HTMLElement) => {
    const toastEl = el.closest<HTMLElement>("[data-sileo-toast]");
    if (toastEl) toastEl.dataset.toastClosing = "true";
    closeToast(id);
  };
  return (
    <span data-toast-head="">
      <span data-toast-title="">{title}</span>
      {closable ? (
        <span {...press(close)} aria-label="Close" data-toast-close="">
          <X aria-hidden="true" strokeWidth={3} />
        </span>
      ) : null}
    </span>
  );
}

/** sileo draws any node as the title; its types ask for a string. */
const head = (id: string, title: string, closable = true) =>
  (<ToastHead id={id} title={title} closable={closable} />) as unknown as string;

/** A failure is read out at once: sileo's region is polite, so the reason also goes to an alert. */
function alerted(title: string, reason: string) {
  return (
    <>
      {reason}
      <span role="alert" className="ds-sr-only">
        {title}. {reason}
      </span>
    </>
  );
}

/* ----------------------------------------------------------------- verbs */

interface Open {
  /** The button's words and what it does. */
  action?: { label: string; onClick: () => void };
}

const button = (open?: Open["action"]): SileoButton | undefined =>
  open ? { title: open.label, onClick: open.onClick } : undefined;

/** The latest plain confirmation, so the same one again counts up instead of queueing copies. */
interface Burst {
  title: string;
  description: string | undefined;
  count: number;
  entry: Waiting;
  id?: string;
  record?: ToastEntry | undefined;
}
let burst: Burst | null = null;
const burstTitle = (b: Burst) => (b.count > 1 ? `${b.title} ×${b.count}` : b.title);

function showSaved(b: Burst, id: string) {
  b.id = id;
  if (b.record) b.record.title = burstTitle(b);
  sileo.success(
    withId(id, {
      title: head(id, burstTitle(b)),
      description: b.description,
      icon: <ToastIcon kind="saved" />,
      duration: SAVED_MS,
    }),
  );
}

export const toast = {
  /** Work finished somewhere the person cannot see. With a `journey`, the toast tells the trip's way. */
  done({ title, subject, journey, action }: { title: string; subject?: string; journey?: Journey } & Open): void {
    enqueue(
      {
        show: (id) =>
          sileo.success(
            withId(id, {
              title: head(id, title),
              icon: <ToastIcon kind="done" />,
              description: journey ? <JourneyBody journey={journey} /> : subject,
              duration: journey ? JOURNEY_MS : DONE_MS,
              button: button(action),
            }),
          ),
        sticky: false,
      },
      {
        kind: "done",
        title,
        text: subject ?? (journey ? `${journey.kind} · ${journey.subject}` : undefined),
        action: action ? { label: action.label, run: action.onClick, closesList: true } : undefined,
      },
    );
  },

  /** Something failed. It stays until closed (or steps aside for others waiting), with Try again. */
  failed({ title, reason, retry }: { title: string; reason: string; retry?: () => void }): void {
    enqueue(
      {
        show: (id) =>
          sileo.error(
            withId(id, {
              title: head(id, title),
              icon: <ToastIcon kind="failed" />,
              description: alerted(title, reason),
              duration: null,
              button: retry ? { title: "Try again", onClick: retry } : undefined,
            }),
          ),
        sticky: true,
      },
      { kind: "failed", title, text: reason, action: retry ? { label: "Try again", run: retry, closesList: false } : undefined },
    );
  },

  /**
   * Work quick enough to wait for: a turning mark, then done or failed in the same toast. The
   * error's own message is never shown; `reason` turns it into words for the person.
   */
  running<T>(
    work: Promise<T>,
    { title, done, failed, reason }: { title: string; done: string | ((result: T) => string); failed: string; reason?: (error: unknown) => string },
  ): Promise<T> {
    enqueue(
      {
        show: (id, record) => {
          sileo
            .promise(work, {
              // Work under way cannot be closed: its result would come back as a toast of its own.
              loading: withId(id, { title: head(id, title, false), icon: <ToastIcon kind="running" /> }),
              success: (result) => {
                const words = typeof done === "function" ? done(result) : done;
                Object.assign(record, { kind: "done", title: words });
                emit();
                return withId(id, { title: head(id, words), icon: <ToastIcon kind="done" />, duration: SAVED_MS });
              },
              error: (error) => {
                Object.assign(record, { kind: "failed", title: failed, text: reason ? reason(error) : undefined });
                emit();
                return withId(id, {
                  title: head(id, failed),
                  icon: <ToastIcon kind="failed" />,
                  description: reason ? alerted(failed, reason(error)) : undefined,
                  duration: STEP_ASIDE_MS * 2,
                });
              },
            })
            .catch(() => undefined);
        },
        sticky: false,
      },
      { kind: "running", title },
    );
    return work;
  },

  /**
   * A change just made. The same title and description again, while that toast waits or shows,
   * counts up on it ("×3"). With `undo`, an Undo that works once: the same toast turns into
   * "Undone", or "Could not undo" if the undo failed.
   */
  saved({ title, description, undo }: { title: string; description?: string; undo?: () => void | Promise<void> }): void {
    if (!undo) {
      const last = burst;
      const live =
        last !== null &&
        last.title === title &&
        last.description === description &&
        (last.id ? current?.id === last.id : waiting.includes(last.entry));
      if (last && live) {
        last.count += 1;
        if (last.record) last.record.title = burstTitle(last);
        if (last.id) showSaved(last, last.id);
        emit();
        return;
      }
      const next: Burst = { title, description, count: 1, entry: { show: () => undefined, sticky: false } };
      next.entry = enqueue({ show: (id) => showSaved(next, id), sticky: false }, { kind: "saved", title, text: description });
      next.record = next.entry.record;
      burst = next;
      return;
    }
    enqueue(
      {
        show: (id, record) => {
          let used = false;
          const undone = () => {
            Object.assign(record, { kind: "saved", text: "Undone" });
            emit();
            sileo.success(withId(id, { title: head(id, "Undone"), description: title, icon: <ToastIcon kind="saved" />, duration: SMALL_MS }));
          };
          const notUndone = () => {
            Object.assign(record, { kind: "failed", text: "Could not undo" });
            emit();
            sileo.error(
              withId(id, { title: head(id, "Could not undo"), description: title, icon: <ToastIcon kind="failed" />, duration: STEP_ASIDE_MS * 2 }),
            );
          };
          sileo.action(
            withId(id, {
              title: head(id, title),
              description,
              icon: <ToastIcon kind="undo" />,
              duration: UNDO_MS,
              button: {
                title: "Undo",
                onClick: () => {
                  if (used) return;
                  used = true;
                  let result: void | Promise<void>;
                  try {
                    result = undo();
                  } catch {
                    notUndone();
                    return;
                  }
                  Promise.resolve(result).then(undone, notUndone);
                },
              },
            }),
          );
        },
        sticky: false,
      },
      { kind: "undo", title, text: description },
    );
  },

  /** Something worth knowing, nothing to do: four seconds. An `icon` replaces the mark. */
  note({ title, description, icon }: { title: string; description?: string; icon?: React.ReactNode }): void {
    enqueue(
      {
        show: (id) =>
          sileo.info(withId(id, { title: head(id, title), description, icon: <ToastIcon kind="note" icon={icon} />, duration: NOTE_MS })),
        sticky: false,
      },
      { kind: "note", title, text: description },
    );
  },

  /** Something needs attention soon (a permit about to lapse): eight seconds. */
  warning({ title, description }: { title: string; description?: string }): void {
    enqueue(
      {
        show: (id) =>
          sileo.warning(withId(id, { title: head(id, title), description, icon: <ToastIcon kind="warning" />, duration: WARNING_MS })),
        sticky: false,
      },
      { kind: "warning", title, text: description },
    );
  },

  copied(what: string): void {
    const title = `${what} copied`;
    enqueue(
      {
        show: (id) => sileo.success(withId(id, { title: head(id, title), icon: <ToastIcon kind="saved" />, duration: SMALL_MS })),
        sticky: false,
      },
      { kind: "saved", title },
    );
  },

  /** The list's Clear: the toast on screen and every one waiting, except failures. */
  clear(): void {
    for (let i = waiting.length - 1; i >= 0; i -= 1) {
      if (!waiting[i]?.sticky) gone(waiting.splice(i, 1)[0]?.record);
    }
    if (current && !current.sticky) {
      sileo.dismiss(current.id);
      vacate();
    } else nudge();
    for (let i = listed.length - 1; i >= 0; i -= 1) {
      if (listed[i]?.state === "gone") listed.splice(i, 1);
    }
    emit();
  },
};

/* ---------------------------------------------------------------- Toaster */

/** The page the toast is read against, after "auto" is resolved. */
export function useToastPage(): "light" | "dark" {
  const { page: chosen } = useToasts();
  const dark = useAppDark();
  return chosen === "auto" ? (dark ? "dark" : "light") : chosen;
}

// Below the sticky top bar at the top; clear of the screen edge at the bottom.
const OFFSET = { top: 76, right: 16, bottom: 16, left: 16 };

/**
 * Mount once inside `.ds`. Places sileo's toasts and the "View all +N" chip, renders the list, and
 * tells the queue when the toast on screen has gone (sileo keeps no callback for it).
 */
export function Toaster() {
  const { showing, others, position: where } = useToasts();
  const pageTone = useToastPage();
  const count = showing ? others : 0;
  const more = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!showing) return;
    let frame = 0;
    // The chip sits just past the toast on the side away from the screen edge: under it at the top,
    // over it at the bottom, lined up with its outer edge. The shape keeps growing for a few
    // hundred ms after the heading is in place, so it is followed.
    const place = (shown: Element | null) => {
      const chip = more.current;
      const pill = shown?.querySelector("[data-sileo-pill]")?.getBoundingClientRect();
      if (!chip || !shown || !pill) return;
      const body = shown.querySelector("[data-sileo-body]")?.getBoundingClientRect();
      const open = body && body.height > 0 ? body : undefined;
      const left = Math.min(pill.left, open?.left ?? pill.left);
      const right = Math.max(pill.right, open?.right ?? 0, shown.querySelector("[data-toast-close]")?.getBoundingClientRect().right ?? 0);
      const top = Math.min(pill.top, open?.top ?? pill.top);
      const bottom = Math.max(pill.bottom, open?.bottom ?? 0);
      const x = where.endsWith("left") ? left : right - chip.offsetWidth;
      chip.style.left = `${Math.max(8, Math.min(x, window.innerWidth - chip.offsetWidth - 8))}px`;
      chip.style.top = `${where.startsWith("top") ? bottom + 10 : top - chip.offsetHeight - 10}px`;
    };
    const report = () => {
      const shown = document.querySelector('.ds [data-sileo-toast]:not([data-exiting="true"]):not([data-toast-closing])');
      toastPresence(shown !== null);
      cancelAnimationFrame(frame);
      let frames = 45;
      const follow = () => {
        place(shown);
        frames -= 1;
        if (frames > 0) frame = requestAnimationFrame(follow);
      };
      follow();
    };
    const watch = new MutationObserver(report);
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-exiting", "data-expanded"] });
    window.addEventListener("resize", report);
    report();
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      window.removeEventListener("resize", report);
    };
  }, [showing, where]);

  return (
    <div className="ds-toaster" data-page={pageTone}>
      {/* sileo's "light" theme is a dark toast for a light page, and the reverse. */}
      <SileoToaster position={where} offset={OFFSET} options={{ roundness: 18 }} theme={pageTone} />
      <button
        ref={more}
        type="button"
        data-toast-more=""
        data-on={count > 0}
        aria-hidden={count === 0}
        tabIndex={count > 0 ? 0 : -1}
        aria-label={`View all, ${count} more`}
        onClick={openToastList}
      >
        View all
        <span key={count} data-toast-count="">
          {count ? `+${count}` : ""}
        </span>
      </button>
      <ToastList />
    </div>
  );
}

const ago = (at: number) => {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

/** Every toast of this session; on-screen and waiting ones are marked, the rest show when they came. */
function ToastList() {
  const { entries, open } = useToasts();
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) closeToastList();
      }}
      title="Notifications"
      subtitle={entries.length ? `${entries.length} this session` : "Nothing yet"}
      footer={
        entries.length ? (
          <Button variant="secondary" size="md" onClick={() => toast.clear()}>
            Clear
          </Button>
        ) : undefined
      }
    >
      {entries.length === 0 ? (
        <p className="ds-toast-empty">Toasts land here as they come, so one that has gone can still be read.</p>
      ) : (
        <ul className="ds-toast-list">
          {entries.map((e) => (
            <li key={e.id}>
              <span className={cn("ds-toast-list-badge", `ds-toast-list-badge--${e.kind}`)} aria-hidden="true">
                <ToastIcon kind={e.kind} />
              </span>
              <span className="ds-toast-list-text">
                <span className="ds-toast-list-line">
                  <b>{e.title}</b>
                  <small data-live={e.state !== "gone"}>{e.state === "showing" ? "On screen" : e.state === "waiting" ? "Waiting" : ago(e.at)}</small>
                </span>
                {e.text ? <small>{e.text}</small> : null}
                {e.action ? (
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => {
                      e.action?.run();
                      if (e.action?.closesList) closeToastList();
                    }}
                  >
                    {e.action.label}
                  </Button>
                ) : null}
              </span>
              <IconButton label={`Remove ${e.title}`} tone="inset" size="sm" onClick={() => removeEntry(e.id)}>
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/** The top bar's way into the list at any time, with the count not yet seen. */
export function NotificationBell() {
  const { unread } = useToasts();
  return (
    <IconButton label="Notifications" count={unread || undefined} onClick={openToastList}>
      <Bell />
    </IconButton>
  );
}
