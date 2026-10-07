import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    clean: true,
    target: "es2022",
    // import.meta.url (used to locate the migrations folder) must also work in the CommonJS build.
    shims: true,
  },
  {
    // Standalone migration command for the deploy-time migration job (no TypeScript runtime needed).
    entry: { "cli/migrate": "src/cli/migrate.ts" },
    format: ["esm"],
    target: "es2022",
    sourcemap: true,
    clean: false,
  },
]);
