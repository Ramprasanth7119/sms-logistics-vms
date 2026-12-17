import "server-only";
import { randomUUID } from "node:crypto";
import { database, isUniqueViolation, loggable } from "./mongo";
import type { DataMode } from "./context";
import { env } from "./env";

// Replaces the BullMQ worker process. Jobs run inside the Next.js server (started from
// src/instrumentation.ts) and can also be triggered by POST /api/v1/internal/cron/:job with the
// CRON_SECRET header, for hosts without a long-running process (e.g. Vercel Cron).

export interface Job {
  name: string;
  /** Interval between runs in the in-process scheduler. */
  everyMs: number;
  /** `deadline` (epoch ms): a job working through a backlog stops there and leaves the rest for the next run. */
  run: (mode: DataMode, deadline: number) => Promise<unknown>;
}

/** Each run's time budget: under Vercel's 60 s function limit, with room to finish the current item. */
export const JOB_BUDGET_MS = 45_000;
export type JobOutcome = "ran" | "skipped" | "failed";

const jobs = new Map<string, Job>();
const running = new Set<string>();

/**
 * A lease in `job_locks` so the same job never runs twice at once, across every server instance.
 * It expires on its own, so a run that dies mid-way never blocks the job for long.
 */
async function takeLease(key: string, owner: string, ms: number, mode: DataMode): Promise<boolean> {
  const now = new Date();
  try {
    await (await database(mode))
      .collection<{ _id: string; lockedUntil: Date; owner: string }>("job_locks")
      .updateOne({ _id: key, lockedUntil: { $lt: now } }, { $set: { lockedUntil: new Date(now.getTime() + ms), owner } }, { upsert: true });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false; // held by another run: the upsert collided with its row
    throw err;
  }
}

async function releaseLease(key: string, owner: string, mode: DataMode): Promise<void> {
  await (await database(mode)).collection<{ _id: string; lockedUntil: Date; owner: string }>("job_locks").updateOne({ _id: key, owner }, { $set: { lockedUntil: new Date(0) } });
}

export function registerJob(job: Job): void {
  jobs.set(job.name, job);
}

export function listJobs(): Job[] {
  return [...jobs.values()];
}

/**
 * Run one job now, within `budgetMs`. "skipped" when the same job is already running anywhere;
 * "failed" when it threw (logged). null when there is no such job.
 */
export async function runJob(name: string, mode: DataMode = "live", budgetMs = JOB_BUDGET_MS): Promise<JobOutcome | null> {
  const job = jobs.get(name);
  if (!job) return null;
  const key = `${name}:${mode}`;
  if (running.has(key)) return "skipped";
  running.add(key);
  const owner = randomUUID();
  let leased = false;
  try {
    leased = await takeLease(key, owner, budgetMs + 15_000, mode);
    if (!leased) return "skipped";
    await job.run(mode, Date.now() + budgetMs);
    return "ran";
  } catch (err) {
    console.error(`Job ${name} (${mode}) failed`, loggable(err));
    return "failed";
  } finally {
    if (leased) await releaseLease(key, owner, mode).catch((err: unknown) => console.error(`Job ${name}: lease release failed`, loggable(err)));
    running.delete(key);
  }
}

const g = globalThis as unknown as { _vmsScheduler?: boolean };

/** Start interval timers for every registered job (once per process). */
export function startScheduler(): void {
  if (g._vmsScheduler || !env().RUN_JOBS_IN_PROCESS) return;
  g._vmsScheduler = true;
  for (const job of jobs.values()) {
    const tick = () => {
      void runJob(job.name, "live");
    };
    setTimeout(tick, 15_000 + Math.random() * 15_000).unref?.();
    setInterval(tick, job.everyMs).unref?.();
  }
  console.log(`Scheduler started: ${[...jobs.keys()].join(", ") || "no jobs"}`);
}
