/**
 * What the office does about a breach (a temperature incident or a route deviation): acknowledge it,
 * hand it to a person, write notes, and close it. Demo only: kept in this browser
 * (decisions.ts useBreachResponses). It never changes a trip or a reading, and nobody is called or
 * messaged: the people are roles, not real contacts.
 */
export type StepKind = "acknowledged" | "assigned" | "note" | "resolved" | "reopened";

export interface ResponseStep {
  kind: StepKind;
  at: string;
  /** Who did it (the login's name). */
  by: string;
  /** assigned: the person it went to. note / resolved: the text. */
  text?: string;
}

export type ResponseStatus = "open" | "acknowledged" | "assigned" | "resolved";

export const RESPONSE_STATUS_LABEL: Record<ResponseStatus, string> = {
  open: "Open",
  acknowledged: "Acknowledged",
  assigned: "Assigned",
  resolved: "Resolved",
};

export const RESPONSE_STATUS_TONE: Record<ResponseStatus, string> = {
  open: "tone-critical",
  acknowledged: "tone-warning",
  assigned: "tone-info",
  resolved: "tone-good",
};

/** Who a breach can be handed to. Roles, not people: the demo has no real contacts. */
export const ASSIGNEES = ["Driver of the vehicle", "Plant supervisor", "Fleet manager", "Reefer service vendor", "Transport office"] as const;

/** The key of a breach: the vehicle and when it started, so the same breach keeps its history. */
export const breachKey = (kind: "temperature" | "route", vehicleId: string, start: string) => `${kind}|${vehicleId}|${start}`;

/** Where a breach stands, from its steps (oldest first). */
export function responseStatus(steps: readonly ResponseStep[] | undefined): ResponseStatus {
  let status: ResponseStatus = "open";
  for (const s of steps ?? []) {
    if (s.kind === "resolved") status = "resolved";
    else if (s.kind === "reopened") status = "open";
    else if (s.kind === "assigned") status = "assigned";
    else if (s.kind === "acknowledged" && status === "open") status = "acknowledged";
  }
  return status;
}

/** The person it was last handed to, if any (since the last reopen). */
export function assignee(steps: readonly ResponseStep[] | undefined): string | undefined {
  let who: string | undefined;
  for (const s of steps ?? []) {
    if (s.kind === "assigned") who = s.text;
    else if (s.kind === "reopened") who = undefined;
  }
  return who;
}

/** Adds a step, refusing ones that make no sense (an empty note, acting on a closed breach). */
export function addStep(steps: readonly ResponseStep[] | undefined, step: ResponseStep): ResponseStep[] | null {
  const list = [...(steps ?? [])];
  const status = responseStatus(list);
  if ((step.kind === "note" || step.kind === "assigned") && !step.text?.trim()) return null;
  if (step.kind === "reopened" ? status !== "resolved" : status === "resolved") return null;
  if (step.kind === "acknowledged" && status !== "open") return null;
  return [...list, { ...step, text: step.text?.trim() || undefined }];
}

export const STEP_LABEL: Record<StepKind, string> = {
  acknowledged: "Acknowledged",
  assigned: "Handed to",
  note: "Note",
  resolved: "Closed",
  reopened: "Reopened",
};
