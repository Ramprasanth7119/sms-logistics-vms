// Starts the in-process job scheduler (replaces the old BullMQ worker) once per server process.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  await import("@/server/modules");
  const { startScheduler } = await import("@/server/core/scheduler");
  startScheduler();
}
