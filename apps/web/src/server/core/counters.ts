import { currentSession, database } from "./mongo";

/**
 * next_tenant_counter(key): the next number of a per-tenant sequence (trip, advance, invoice and
 * work-order numbers), from `tenant_counters` (`${tenantId}:${key}`). One atomic `$inc` with upsert,
 * in the ambient transaction when there is one: two concurrent callers never get the same number,
 * and a rolled-back transaction gives its number back. Raw collection, so collection defaults
 * cannot clash with the `$inc` on upsert.
 */
export async function nextTenantCounter(tenantId: string, key: string): Promise<number> {
  const session = currentSession();
  const row = await (await database())
    .collection<{ _id: string; tenantId: string; key: string; value: number }>("tenant_counters")
    .findOneAndUpdate({ _id: `${tenantId}:${key}` }, { $inc: { value: 1 }, $setOnInsert: { tenantId, key } }, { upsert: true, returnDocument: "after", ...(session ? { session } : {}) });
  return Number(row!.value);
}
