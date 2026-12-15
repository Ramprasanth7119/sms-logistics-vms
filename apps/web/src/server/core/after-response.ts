import "server-only";
import { after } from "next/server";

/**
 * Runs `work` once the response has been sent, so the caller's reply time does not depend on it.
 * Outside a Next request (tests, scripts) it starts right away without being awaited.
 */
export function afterResponse(label: string, work: () => Promise<unknown>): void {
  const run = () => work().catch((err: unknown) => console.error(`${label} failed`, err instanceof Error ? err.message : err));
  try {
    after(run);
  } catch {
    void run();
  }
}
