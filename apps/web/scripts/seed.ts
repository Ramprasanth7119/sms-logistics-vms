/**
 * Data loading CLI (run from apps/web):
 *
 *   npm run db:import -- [--trucks <xlsx>] [--booking <xlsx>] [--indent <xlsx>] [--reset]
 *       Imports the client's spreadsheets into the database (MONGODB_DB).
 *       Env: IMPORT_ADMIN_EMAIL (default admin@smslogistics.in), IMPORT_ADMIN_PASSWORD (required),
 *            IMPORT_TENANT_NAME (default "SMS Logistics").
 *       --reset drops every collection of MONGODB_DB first (a clean rebuild from the sheets).
 *
 * Runs with tsx and the react-server condition so server-only modules load outside Next.js.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env", "../../.env"]) if (existsSync(f)) process.loadEnvFile(f);

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  // Register the collections (policies, indexes, extra defaults) the data loaders write. Only the
  // collection definitions are loaded, not the routes, so this works while modules are being edited.
  await import("@/server/core/collections");
  for (const m of ["auth", "master-data", "fleet", "files", "trips", "tracking", "fuel", "finance", "maintenance", "alerts", "sync", "advances"]) {
    await import(`@/server/modules/${m}/collections`).catch(() => undefined);
  }
  const { importLiveData } = await import("@/server/seed/run");
  const { mongoClient } = await import("@/server/core/mongo");

  if (cmd === "import") {
    if (process.env.NODE_ENV === "production" && !args.includes("--yes")) throw new Error("Refusing to import into production without --yes");
    const password = process.env.IMPORT_ADMIN_PASSWORD;
    if (!password || password.length < 10) throw new Error("Set IMPORT_ADMIN_PASSWORD (10+ characters) for the admin account");
    const docs = resolve(process.env.USERPROFILE ?? process.env.HOME ?? ".", "Documents");
    const downloads = resolve(process.env.USERPROFILE ?? process.env.HOME ?? ".", "Downloads");
    const pick = (given: string | undefined, fallback: string) => {
      const p = given ?? fallback;
      if (!existsSync(p)) throw new Error(`File not found: ${p}`);
      return p;
    };
    const report = await importLiveData({
      trucksFile: pick(flag("trucks"), resolve(downloads, "MRF truck details.xlsx")),
      bookingFile: pick(flag("booking"), resolve(docs, "Today Booking.xlsx")),
      indentFile: pick(flag("indent"), resolve(docs, "Indent Sheet.xlsx")),
      tenantName: process.env.IMPORT_TENANT_NAME ?? "SMS Logistics",
      tenantSlug: process.env.IMPORT_TENANT_SLUG ?? "sms-logistics",
      adminEmail: process.env.IMPORT_ADMIN_EMAIL ?? "admin@smslogistics.in",
      adminName: process.env.IMPORT_ADMIN_NAME ?? "SMS Logistics Admin",
      adminPassword: password,
      reset: args.includes("--reset"),
    });
    console.log(JSON.stringify(report, null, 2));
  } else if (cmd === "client-customers") {
    // Dev only: MRF, Apollo, Apollo DC (under Apollo) and Milk for the tenant slug given with --tenant.
    if (process.env.NODE_ENV === "production") throw new Error("Not for production: create the customers in the app instead");
    const { sys } = await import("@/server/core/mongo");
    const { ensureClientCustomers } = await import("@/server/seed/client-fixtures");
    const tenant = await sys("tenants").findOne({ slug: flag("tenant") ?? "sms-logistics" });
    if (!tenant) throw new Error("Tenant not found");
    console.log(JSON.stringify(await ensureClientCustomers(tenant._id as string), null, 2));
  } else {
    throw new Error("Usage: seed.ts import [--trucks f --booking f --indent f]");
  }
  await (await mongoClient()).close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
