import { createDb, createPool } from "../client";
import { seedDemo } from "../seed/demo";
import { linkDemoDriver, seedBranches, seedFleet } from "../seed/fleet";
import { seedTracking } from "../seed/tracking";
import { seedAlerts } from "../seed/alerts";
import { seedFinance } from "../seed/finance";
import { seedMaintenance } from "../seed/maintenance";
import { seedFuel } from "../seed/fuel";
import { requireEnv } from "./env";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed demo data with NODE_ENV=production");
  process.exit(1);
}

const pool = createPool({ connectionString: requireEnv("DATABASE_OWNER_URL"), max: 1, applicationName: "vms-seed" });
try {
  const result = await seedDemo(createDb(pool), { password: requireEnv("SEED_PASSWORD") });
  const fleet = await seedFleet(createDb(pool), result.tenantId);
  if (fleet.created) {
    console.log(`✔ Demo fleet: ${fleet.vehicles} vehicles, ${fleet.drivers} drivers, ${fleet.devices} devices, ${fleet.documents} documents`);
  }
  const newBranches = await seedBranches(createDb(pool), result.tenantId);
  if (newBranches) console.log(`✔ ${newBranches} demo branches`);
  if (await linkDemoDriver(createDb(pool), result.tenantId, "+919800000001")) console.log("✔ Demo driver account linked to driver MRF-D001");
  const tracking = await seedTracking(createDb(pool), result.tenantId, {
    simulatorToken: process.env.SIMULATOR_GPS_TOKEN ?? "vms-dev-simulator-token",
    historyDays: Number(process.env.SEED_TRIP_DAYS ?? 14),
  });
  if (tracking.created) {
    console.log(`✔ Trips: ${tracking.trips} (${tracking.running} under way), ${tracking.geofences} geofences, ${tracking.positions} GPS positions`);
    console.log("  Run the GPS simulator to see vehicles move: npm run gps:simulate --workspace @vms/api");
  }
  const fuel = await seedFuel(createDb(pool), result.tenantId);
  if (fuel.created) console.log(`✔ Fuel: ${fuel.transactions} fills, ${fuel.events} sensor events and anomalies`);
  const finance = await seedFinance(createDb(pool), result.tenantId);
  if (finance.created) console.log(`✔ Finance: ${finance.entries} entries, ${finance.invoices} invoices, ${finance.bills} bills`);
  const maint = await seedMaintenance(createDb(pool), result.tenantId);
  if (maint.created) console.log(`✔ Maintenance: ${maint.plans} plans, ${maint.workOrders} work orders, ${maint.components} tyres and batteries`);
  const alertSeed = await seedAlerts(createDb(pool), result.tenantId);
  if (alertSeed.created) console.log(`✔ Alerts: rules and ${alertSeed.alerts} alerts of history`);
  if (!result.created) {
    console.log(`Demo tenant ${result.tenantId} already existed.`);
  } else {
    console.log(`✔ Demo tenant ${result.tenantId} created with vendors ${Object.keys(result.vendorIds).join(", ")}`);
    console.table(result.users);
    console.log("All email users share the SEED_PASSWORD. Phone users sign in with OTP.");
  }
} finally {
  await pool.end();
}
