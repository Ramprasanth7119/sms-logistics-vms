import "server-only";
import { uuidv7 } from "@vms/domain";
import { sys } from "@/server/core/mongo";

/**
 * Dev fixtures for the client logins (client meeting 16 Dec 2026, item 12): the three client customers.
 * Milk is not one of them: the client confirmed only MRF, Apollo and Apollo DC (Milk work is separate).
 * Apollo DC is a sub-customer of Apollo (parent = Apollo), so the Apollo login also sees Apollo DC trips.
 * Idempotent: matches by code; never run against the live database by the code (owner steps in the PR).
 * The client roles themselves (client_viewer, department_admin) come from the catalog sync.
 */
export const CLIENT_CUSTOMER_FIXTURES = [
  { code: "MRF", name: "MRF", parent: null },
  { code: "APOLLO", name: "Apollo", parent: null },
  { code: "APOLLO-DC", name: "Apollo DC", parent: "APOLLO" },
] as const;

export async function ensureClientCustomers(tenantId: string): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const c of CLIENT_CUSTOMER_FIXTURES) {
    const existing = await sys("customers").findOne({ tenantId, code: c.code, deletedAt: null }, { projection: { _id: 1 } });
    if (existing) {
      ids[c.code] = existing._id as string;
      continue;
    }
    const id = uuidv7();
    await sys("customers").insertOne({ id, tenantId, code: c.code, name: c.name, billingAddress: { country: "IN" }, parentCustomerId: null });
    ids[c.code] = id;
  }
  for (const c of CLIENT_CUSTOMER_FIXTURES) {
    if (c.parent) await sys("customers").updateOne({ _id: ids[c.code]! }, { $set: { parentCustomerId: ids[c.parent]! } });
  }
  return ids;
}
