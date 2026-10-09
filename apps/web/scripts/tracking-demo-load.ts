/**
 * Load (or remove) the Live tracking demo in MONGODB_DB for one organization, without the browser's
 * request limits. Run from apps/web:
 *
 *   npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/tracking-demo-load.ts [seed|clear] [tenant-slug]
 *
 * Same code as the tracking page's "Load demo" / "Remove demo" (modules/tracking/demo.ts).
 */
import { existsSync } from "node:fs";

for (const f of [".env.local", ".env"]) if (existsSync(f)) process.loadEnvFile(f);
process.env.RUN_JOBS_IN_PROCESS = "false";

async function main() {
  const action = (process.argv[2] ?? "seed") as "seed" | "clear";
  const slug = process.argv[3] ?? "sms-logistics";
  await import("@/server/modules");
  const { runAsSystem } = await import("@/server/core/context");
  const { mongoClient, sys } = await import("@/server/core/mongo");
  const { trackingDemoService } = await import("@/server/modules/tracking/demo");
  const tenant = await sys("tenants").findOne({ slug }, { projection: { _id: 1, name: 1 } });
  if (!tenant) throw new Error(`No organization "${slug}" in ${process.env.MONGODB_DB}`);
  console.log(`${action} demo for ${tenant.name} in ${process.env.MONGODB_DB}`);
  const status = await runAsSystem(String(tenant._id), "Demo simulation", async () => {
    const { currentAuth } = await import("@/server/core/context");
    let s = await trackingDemoService.act(currentAuth(), action);
    for (let i = 0; action === "seed" && s.loading && i < 200; i++) {
      console.log(`  step ${s.loading.done}/${s.loading.total}`);
      s = await trackingDemoService.act(currentAuth(), "seed");
    }
    return s;
  });
  console.log(JSON.stringify({ present: status.present, on: status.on, vehicles: status.vehicles.map((v) => `${v.scenario}: ${v.registrationNumber}`), geofences: status.geofences.map((g) => g.name), notes: status.notes }, null, 2));
  await (await mongoClient()).close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
