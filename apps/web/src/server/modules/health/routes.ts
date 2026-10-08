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
