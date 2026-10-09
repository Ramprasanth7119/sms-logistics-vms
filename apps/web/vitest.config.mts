import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    setupFiles: ["fake-indexeddb/auto"],
    // The app calls its own origin (/api/v1); tests have no page origin, so give the client a full URL.
    env: { NEXT_PUBLIC_API_URL: "http://localhost/api/v1" },
  },
});
