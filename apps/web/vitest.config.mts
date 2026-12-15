import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("./src", import.meta.url));

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: { "@": src } },
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          environment: "node",
          setupFiles: ["fake-indexeddb/auto"],
          // The app calls its own origin (/api/v1); tests have no page origin, so give the client a full URL.
          env: { NEXT_PUBLIC_API_URL: "http://localhost/api/v1" },
        },
      },
      {
        resolve: { alias: { "@": src, "server-only": fileURLToPath(new URL("./test/integration/server-only-stub.ts", import.meta.url)) } },
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          environment: "node",
          // One in-memory replica set for the run; each test file uses its own database on it.
          globalSetup: ["test/integration/global-setup.ts"],
          setupFiles: ["test/integration/setup-env.ts"],
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
