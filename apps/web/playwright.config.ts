import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against a running stack: `npm run infra:up`, migrated + seeded database,
 * the API on :4000 and the web app on :3000 (see README → Running locally).
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  // The stack (API, worker, database, simulator) runs on the same machine; ten browsers at once
  // (the default on a 20-core laptop) starve it. Four keeps the run fast and the timings honest.
  workers: process.env.CI ? 2 : 4,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    // The older specs sign in with the demo accounts (E2E_DEMO=1); by default only the MRF spec,
    // which runs read-only against the real data, is run.
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, ...(process.env.E2E_CHROME ? { launchOptions: { executablePath: process.env.E2E_CHROME } } : {}) },
      ...(process.env.E2E_DEMO ? { testIgnore: /responsive.spec.ts/ } : { testMatch: /mrf\.spec\.ts/ }),
    },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /responsive\.spec\.ts/ },
  ],
});
