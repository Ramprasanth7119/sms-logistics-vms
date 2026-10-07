import { ensureLoginRoles, runMigrations } from "../migrate";
import { requireEnv } from "./env";

const ownerUrl = requireEnv("DATABASE_OWNER_URL");

await runMigrations(ownerUrl);
console.log("✔ migrations applied and permission catalog synced");

if (process.env.DB_MANAGE_LOGIN_ROLES === "true") {
  await ensureLoginRoles(ownerUrl, {
    api: { user: requireEnv("DB_API_USER"), password: requireEnv("DB_API_PASSWORD") },
    worker: { user: requireEnv("DB_WORKER_USER"), password: requireEnv("DB_WORKER_PASSWORD") },
  });
  console.log("✔ login roles ensured");
}
