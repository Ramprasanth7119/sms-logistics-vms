import type { NextConfig } from "next";

/**
 * The web app is a static, client-rendered build: all data comes from the VMS API.
 * This keeps it deployable to a CDN and packageable as a mobile app (Capacitor) later,
 * and is what the offline engine (Phase 3) builds on.
 */
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
