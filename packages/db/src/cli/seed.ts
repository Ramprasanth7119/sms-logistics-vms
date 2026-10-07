import { createDb, createPool } from "../client";
import { seedDemo } from "../seed/demo";
import { requireEnv } from "./env";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed demo data with NODE_ENV=production");
  process.exit(1);
}

const pool = createPool({ connectionString: requireEnv("DATABASE_OWNER_URL"), max: 1, applicationName: "vms-seed" });
try {
  const result = await seedDemo(createDb(pool), { password: requireEnv("SEED_PASSWORD") });
  if (!result.created) {
    console.log(`Demo tenant already exists (${result.tenantId}) — nothing changed.`);
  } else {
    console.log(`✔ Demo tenant ${result.tenantId} created with vendors ${Object.keys(result.vendorIds).join(", ")}`);
    console.table(result.users);
    console.log("All email users share the SEED_PASSWORD. Phone users sign in with OTP.");
  }
} finally {
  await pool.end();
}
