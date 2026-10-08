import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

/**
 * Standalone app: the UI and the API (src/app/api/v1, backed by MongoDB) are served by one
 * Next.js server. The pages stay client-rendered; data comes from /api/v1 like before.
 */
const nextConfig: NextConfig = {
  output: "standalone",
  // Monorepo: trace workspace packages (@vms/*) from the repository root into the standalone output.
  outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
  images: { unoptimized: true },
  reactStrictMode: true,
  // Type checking runs as its own build step (`tsc --noEmit` in package.json) instead of inside next build,
  // which would type-check the same code a second time and double peak memory.
  typescript: { ignoreBuildErrors: true },
  poweredByHeader: false,
  // argon2 is a native module: load it from node_modules at runtime instead of bundling it.
  serverExternalPackages: ["argon2", "mongodb"],
};

export default nextConfig;
