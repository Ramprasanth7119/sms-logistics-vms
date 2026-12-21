import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/** Hosts the map style and its tiles, sprites and fonts load from (lib/map.ts). */
const mapOrigins = [
  process.env.NEXT_PUBLIC_MAP_STYLE_LIGHT ?? "https://tiles.openfreemap.org/styles/positron",
  process.env.NEXT_PUBLIC_MAP_STYLE_DARK ?? "https://tiles.openfreemap.org/styles/dark",
  // Satellite photos and their labels (lib/map.ts SATELLITE_TILES).
  process.env.NEXT_PUBLIC_SATELLITE_TILES?.replace(/\{[a-z]\}/g, "0") ?? "https://server.arcgisonline.com",
  process.env.NEXT_PUBLIC_SATELLITE_LABELS?.replace(/\{[a-z]\}/g, "0") || "https://server.arcgisonline.com",
  process.env.NEXT_PUBLIC_MAP_GLYPHS?.replace(/\{[a-z]+\}/g, "0") ?? "https://tiles.openfreemap.org",
].map((u) => new URL(u).origin);
const mapHosts = [...new Set(mapOrigins)].join(" ");

/**
 * Report-only for now: violations are logged by /api/v1/health/csp-report and nothing is blocked.
 * After a quiet week, rename the header to Content-Security-Policy to enforce it.
 * Scripts need 'unsafe-inline' because Next writes its own inline bootstrap scripts into the static
 * pages; nonces would force every page to render per request.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' blob: data: ${mapHosts}`,
  "font-src 'self' data:",
  `connect-src 'self' ${mapHosts}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "report-uri /api/v1/health/csp-report",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy-Report-Only", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
  // Browsers ignore this over plain http, so local development is unaffected.
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
];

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
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
