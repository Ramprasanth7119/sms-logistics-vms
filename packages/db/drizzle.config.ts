import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  dbCredentials: {
    url: process.env.DATABASE_OWNER_URL ?? "postgres://vms_owner:vms_owner_dev@localhost:5433/vms",
  },
  strict: true,
  verbose: true,
});
