import "server-only";
import { runUnauthenticated } from "@/server/core/context";
import { registerJob } from "@/server/core/scheduler";
import { flagUnbilledRefills } from "./fuel.service";

// Port of TelemetryConsumer.flagUnbilledRefills() (apps/api/src/worker/telemetry.consumer.ts), which
// called fuel_flag_unbilled_refills() every minute with the worker role (no tenant scope).

registerJob({
  name: "fuel.flag-unbilled-refills",
  everyMs: 60_000,
  run: (mode) => runUnauthenticated(() => flagUnbilledRefills(), mode),
});
