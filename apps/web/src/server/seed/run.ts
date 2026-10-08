import { mongoClient, dbNameFor, syncIndexes } from "@/server/core/mongo";
import { syncCatalog } from "@/server/modules/auth/catalog";
import { SeedDb } from "./db";
import { type ExcelImportOptions, importExcel } from "./excel-import";
import { backfillSyncLog } from "./sync-backfill";

/** Loads the organization's own data, imported from their Excel sheets. There is no sample dataset. */
export async function importLiveData(options: ExcelImportOptions & { reset?: boolean }): Promise<Record<string, unknown>> {
  const client = await mongoClient();
  const db = new SeedDb(client, client.db(dbNameFor("live")));
  if (options.reset) {
    // Start over: drop every collection of this database (the import recreates the organization and admin).
    for (const c of await db.db.listCollections({}, { nameOnly: true }).toArray()) {
      if (!c.name.startsWith("system.")) await db.db.collection(c.name).drop();
    }
  }
  await syncIndexes("live");
  await syncCatalog("live");
  const report = await importExcel(db, options);
  const synced = await backfillSyncLog(db, report.tenantId);
  const { rows, ...summary } = report;
  return { ...summary, rowOutcomes: rows.reduce<Record<string, number>>((m, r) => ((m[r.outcome] = (m[r.outcome] ?? 0) + 1), m), {}), synced };
}
