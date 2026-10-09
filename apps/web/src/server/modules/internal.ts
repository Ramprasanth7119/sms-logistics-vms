import "server-only";
import { timingSafeEqual } from "node:crypto";
import { env } from "../core/env";
import { Errors } from "../core/errors";
import { listJobs, runJob } from "../core/scheduler";
import { route } from "../core/router";

// Scheduled jobs for hosts without a long-running process:
//   GET  /api/v1/internal/cron/:job   header  Authorization: Bearer <CRON_SECRET>   (Vercel Cron)
//   POST /api/v1/internal/cron/:job   header  x-cron-secret: <CRON_SECRET>
// :job is a job name, or "all" to run every job once.

function authorized(given: string): boolean {
  const secret = env().CRON_SECRET;
  return !!secret && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

async function run(job: string) {
  const mode = "live" as const;
  if (job === "all") {
    for (const j of listJobs()) await runJob(j.name, mode);
    return { ran: listJobs().map((j) => j.name) };
  }
  if (!(await runJob(job, mode))) throw Errors.notFound("Job");
  return { ran: [job] };
}

route({
  method: "GET",
  path: "/internal/cron/:job",
  access: "public",
  handler: async ({ params, header }) => {
    if (!authorized((header("authorization") ?? "").replace(/^Bearer\s+/i, ""))) throw Errors.forbidden();
    return run(params.job!);
  },
});

route({
  method: "POST",
  path: "/internal/cron/:job",
  access: "public",
  status: 200,
  handler: async ({ params, header }) => {
    if (!authorized(header("x-cron-secret") ?? "")) throw Errors.forbidden();
    return run(params.job!);
  },
});
