/**
 * One-off data migrations for the audit fixes (run from apps/web, against MONGODB_DB):
 *
 *   npm run db:migrate -- trip-invoices [--apply]
 *       Records on each trip the live invoice it is on (trips.invoiceId). Stops, listing the
 *       trips, when a trip is on two live invoices: finance resolves those by hand first.
 *
 *   npm run db:migrate -- references
 *       Lists the records that would stop the new unique indexes (UTRs on advances, fuel bill
 *       numbers per truck, recovery references). The server builds those indexes at start-up and
 *       logs an error while duplicates remain; resolve these first. Read-only.
 *
 * Without --apply nothing is written: the run only reports what it would do.
 */
import { existsSync } from "node:fs";

for (const f of [".env.local", ".env", "../../.env"]) if (existsSync(f)) process.loadEnvFile(f);

const [cmd, ...rest] = process.argv.slice(2);
const apply = rest.includes("--apply");

async function tripInvoices(): Promise<void> {
  const { mongoClient, dbNameFor } = await import("@/server/core/mongo");
  const db = (await mongoClient()).db(dbNameFor("live"));
  console.log(`Database: ${db.databaseName}`);
  const live = await db.collection("invoices").find({ status: { $ne: "cancelled" } }, { projection: { _id: 1, number: 1 } }).toArray();
  const number = new Map(live.map((i) => [String(i._id), (i.number as string | null) ?? "draft"]));
  const lines = await db
    .collection("invoice_lines")
    .find({ invoiceId: { $in: live.map((i) => i._id) }, tripId: { $type: "string" } }, { projection: { tripId: 1, invoiceId: 1 } })
    .toArray();
  const byTrip = new Map<string, Set<string>>();
  for (const l of lines) byTrip.set(l.tripId as string, (byTrip.get(l.tripId as string) ?? new Set()).add(l.invoiceId as string));

  const doubled = [...byTrip].filter(([, invoices]) => invoices.size > 1);
  if (doubled.length) {
    const codes = new Map<string, string>((await db.collection<{ _id: string; code: string }>("trips").find({ _id: { $in: doubled.map(([t]) => t) } }, { projection: { code: 1 } }).toArray()).map((t) => [t._id, t.code]));
    console.error(`Stopped: ${doubled.length} trip(s) are on more than one live invoice. Cancel the extra invoices, then run again.`);
    for (const [trip, invoices] of doubled) console.error(`  ${codes.get(trip) ?? trip}: ${[...invoices].map((i) => number.get(i)).join(", ")}`);
    process.exitCode = 1;
    return;
  }
  const writes = [...byTrip].map(([tripId, invoices]) => ({ updateOne: { filter: { _id: tripId }, update: { $set: { invoiceId: [...invoices][0] } } } }));
  console.log(`${writes.length} trip(s) are on a live invoice.`);
  if (!apply) return console.log("Dry run: nothing written. Run again with --apply to record them.");
  if (writes.length) {
    const res = await db.collection("trips").bulkWrite(writes as never);
    console.log(`Recorded the invoice on ${res.modifiedCount} trip(s).`);
  }
}

async function references(): Promise<void> {
  const { mongoClient, dbNameFor } = await import("@/server/core/mongo");
  const db = (await mongoClient()).db(dbNameFor("live"));
  console.log(`Database: ${db.databaseName}`);
  const checks = [
    { label: "Advance UTRs", coll: "driver_advances", match: { paymentReference: { $type: "string" }, importKey: null, deletedAt: null }, key: { tenantId: "$tenantId", ref: "$paymentReference" }, show: "$code" },
    { label: "Fuel bills per truck", coll: "fuel_transactions", match: { billNumber: { $type: "string" }, status: { $in: ["pending", "approved"] } }, key: { tenantId: "$tenantId", vehicleId: "$vehicleId", ref: "$billNumber" }, show: "$_id" },
    { label: "Recovery references", coll: "advance_settlements", match: { kind: "recovery", reference: { $type: "string" }, status: { $in: ["submitted", "approved"] } }, key: { tenantId: "$tenantId", ref: "$reference" }, show: "$_id" },
  ];
  let found = 0;
  for (const c of checks) {
    const dups = await db
      .collection(c.coll)
      .aggregate([{ $match: c.match }, { $group: { _id: c.key, n: { $sum: 1 }, rows: { $push: c.show } } }, { $match: { n: { $gt: 1 } } }])
      .toArray();
    found += dups.length;
    console.log(`${c.label}: ${dups.length ? `${dups.length} duplicate value(s)` : "no duplicates"}`);
    for (const d of dups) console.log(`  ${(d._id as { ref: string }).ref}: ${(d.rows as string[]).join(", ")}`);
  }
  if (found) process.exitCode = 1;
}

async function main(): Promise<void> {
  if (cmd === "trip-invoices") await tripInvoices();
  else if (cmd === "references") await references();
  else {
    console.error("Usage: npm run db:migrate -- trip-invoices [--apply] | references");
    process.exitCode = 1;
  }
  const { mongoClient } = await import("@/server/core/mongo");
  await (await mongoClient()).close();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
