import "server-only";
import { timingSafeEqual } from "node:crypto";
import { env } from "../core/env";
import { Errors } from "../core/errors";
import { listJobs, runJob } from "../core/scheduler";
import { route } from "../core/router";

// Scheduled jobs for hosts without a long-running process (Vercel Cron etc.):
//   POST /api/v1/internal/cron/:job   header  x-cron-secret: <CRON_SECRET>
route({
  method: "POST",
  path: "/internal/cron/:job",
  access: "public",
  status: 200,
  handler: async ({ params, header }) => {
    const secret = env().CRON_SECRET;
    const given = header("x-cron-secret") ?? "";
    if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) throw Errors.forbidden();
    const mode = "live" as const;
    if (params.job === "all") {
      for (const j of listJobs()) await runJob(j.name, mode);
      return { ran: listJobs().map((j) => j.name) };
    }
    if (!(await runJob(params.job!, mode))) throw Errors.notFound("Job");
    return { ran: [params.job] };
  },
});
