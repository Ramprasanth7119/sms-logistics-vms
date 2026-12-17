import "server-only";
import { uuidv7 } from "@vms/domain";
import { auditService } from "../../core/audit";
import { database } from "../../core/mongo";
import { env } from "../../core/env";
import { registerJob } from "../../core/scheduler";

const WEEK_MS = 7 * 86_400_000;

/**
 * Weekly check of every audit chain. The job is offered every run (hourly in process, daily by
 * Vercel Cron) and does the check only when the last clean check is a week old, so a broken,
 * unverifiable or unfinished result is checked again on the next run. Each check is recorded in
 * `audit_verifications`; a broken or unverifiable chain fails the job, so the cron log shows it.
 */
registerJob({
  name: "audit-chain-verify",
  everyMs: 60 * 60 * 1000,
  run: async (mode, deadline) => {
    const db = await database(mode);
    const runs = db.collection<{ _id: string; at: Date; ok: boolean; keyed: boolean; checks: unknown[] }>("audit_verifications");
    const lastOk = await runs.findOne({ ok: true }, { sort: { at: -1 }, projection: { at: 1 } });
    if (lastOk && Date.now() - lastOk.at.getTime() < WEEK_MS) return;

    const keyed = !!env().AUDIT_HMAC_KEY;
    if (!keyed && env().NODE_ENV === "production") console.warn("AUDIT_HMAC_KEY is not set: the audit log is chained with plain SHA-256, which anyone who can write to the database can recompute.");
    const checks = await auditService.verifyAllChains(mode, deadline);
    const bad = checks.filter((c) => c.status === "broken" || c.status === "unverifiable");
    const ok = checks.every((c) => c.status === "ok");
    await runs.insertOne({ _id: uuidv7(), at: new Date(), ok, keyed, checks });
    if (bad.length) {
      const detail = bad.map((c) => `${c.chain}: ${c.status}${c.brokenAt ? ` at seq ${c.brokenAt}` : ""} (${c.reason})`).join("; ");
      throw new Error(`Audit chain check failed: ${detail}`);
    }
    // shortcut: a chain too long for one run's time budget is re-walked from the start each run; add a checkpoint if that happens.
    if (!ok) console.warn("Audit chain check ran out of time; it runs again next time", checks.filter((c) => c.status === "incomplete").map((c) => c.chain));
    else console.log("Audit chain check passed", { chains: checks.length, rows: checks.reduce((n, c) => n + c.rows, 0), keyed });
  },
});
