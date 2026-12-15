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

/** One job's failure never stops the others; any failure answers 500 so Vercel's cron log shows it. */
async function run(job: string) {
  const mode = "live" as const;
  const names = job === "all" ? listJobs().map((j) => j.name) : [job];
  const results: Record<string, string> = {};
  for (const name of names) {
    const outcome = await runJob(name, mode);
    if (!outcome) throw Errors.notFound("Job");
    results[name] = outcome;
  }
  const failed = Object.keys(results).filter((n) => results[n] === "failed");
  if (failed.length) return new Response(JSON.stringify({ results, failed }), { status: 500, headers: { "content-type": "application/json" } });
  return { results };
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
