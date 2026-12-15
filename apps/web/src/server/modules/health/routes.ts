import "server-only";
import { database } from "../../core/mongo";
import { route } from "../../core/router";

// Port of apps/api/src/modules/health/health.controller.ts (Postgres + Redis → MongoDB).

/** Liveness: the process is running. */
route({ method: "GET", path: "/health/live", access: "public", skipThrottle: true, handler: () => ({ status: "ok" }) });

/** Readiness: dependencies are reachable. Used by the load balancer. */
route({
  method: "GET",
  path: "/health/ready",
  access: "public",
  skipThrottle: true,
  handler: async () => {
    const checks: Record<string, "ok" | "down"> = {};
    await database("live")
      .then((db) => db.command({ ping: 1 }))
      .then(
        () => (checks.database = "ok"),
        () => (checks.database = "down"),
      );
    if (Object.values(checks).some((c) => c !== "ok")) {
      return new Response(
        JSON.stringify({ type: "https://docs.vms.app/errors/internal_error", title: "Service Unavailable", status: 503, code: "internal_error", detail: "degraded", checks }),
        { status: 503, headers: { "content-type": "application/problem+json" } },
      );
    }
    return { status: "ok", checks };
  },
});

/**
 * Content-Security-Policy violation reports (the policy runs report-only first; see next.config.ts).
 * Browsers send `application/csp-report` (`{"csp-report": {...}}`) or Reporting API batches.
 * Only the fields needed to fix the policy are logged; the page address is cut at its path.
 */
route({
  method: "POST",
  path: "/health/csp-report",
  access: "public",
  throttle: { limit: 60, ttlMs: 60_000 },
  bodyLimit: 16_384,
  status: 204,
  handler: ({ body }) => {
    const reports = (Array.isArray(body) ? body.map((r) => r?.body) : [(body as { "csp-report"?: unknown } | null)?.["csp-report"]]) as Array<Record<string, unknown> | undefined>;
    const path = (v: unknown) => (typeof v === "string" ? v.split(/[?#]/)[0]!.slice(0, 200) : null);
    for (const r of reports.slice(0, 10)) {
      if (!r || typeof r !== "object") continue;
      console.warn(
        "CSP violation",
        JSON.stringify({
          directive: r["effective-directive"] ?? r.effectiveDirective ?? r["violated-directive"] ?? null,
          blocked: path(r["blocked-uri"] ?? r.blockedURL),
          page: path(r["document-uri"] ?? r.documentURL),
          source: path(r["source-file"] ?? r.sourceFile),
          line: r["line-number"] ?? r.lineNumber ?? null,
        }),
      );
    }
  },
});
