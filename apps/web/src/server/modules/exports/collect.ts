// Reads a list page by page for an export, within a row cap and a time budget (pure: no database).
import type { Page } from "@vms/contracts";

/** Most rows one export writes. */
export const EXPORT_MAX_ROWS = 20_000;
/** Stop reading new pages after this long, leaving time to build and send the file (Vercel allows 60 s). */
export const EXPORT_BUDGET_MS = 40_000;

export async function collectRows<T>(fetchPage: (cursor: string | undefined) => Promise<Page<T>>, max = EXPORT_MAX_ROWS, budgetMs = EXPORT_BUDGET_MS) {
  const started = Date.now();
  const rows: T[] = [];
  let cursor: string | undefined;
  let reason: string | null = null;
  for (;;) {
    const page = await fetchPage(cursor);
    rows.push(...page.items);
    if (!page.nextCursor) break;
    if (rows.length >= max) {
      reason = `limit of ${max.toLocaleString("en-IN")} rows`;
      break;
    }
    if (Date.now() - started > budgetMs) {
      reason = "time limit";
      break;
    }
    cursor = page.nextCursor;
  }
  const kept = rows.slice(0, max);
  return { rows: kept, truncated: reason ? { shown: kept.length, reason } : undefined };
}

