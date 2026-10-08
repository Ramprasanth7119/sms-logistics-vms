import "server-only";
import type { DataMode } from "./context";
import { env } from "./env";

// Replaces the BullMQ worker process. Jobs run inside the Next.js server (started from
// src/instrumentation.ts) and can also be triggered by POST /api/v1/internal/cron/:job with the
// CRON_SECRET header, for hosts without a long-running process (e.g. Vercel Cron).

export interface Job {
  name: string;
  /** Interval between runs in the in-process scheduler. */
  everyMs: number;
  run: (mode: DataMode) => Promise<unknown>;
}

const jobs = new Map<string, Job>();
const running = new Set<string>();

export function registerJob(job: Job): void {
  jobs.set(job.name, job);
}

export function listJobs(): Job[] {
  return [...jobs.values()];
}

/** Run one job now (skips if the same job is still running in this process). */
export async function runJob(name: string, mode: DataMode = "live"): Promise<boolean> {
  const job = jobs.get(name);
  if (!job) return false;
  const key = `${name}:${mode}`;
  if (running.has(key)) return true;
  running.add(key);
  try {
    await job.run(mode);
  } catch (err) {
    console.error(`Job ${name} (${mode}) failed`, err);
  } finally {
    running.delete(key);
  }
  return true;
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
