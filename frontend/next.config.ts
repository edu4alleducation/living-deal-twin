import type { NextConfig } from "next";
import path from "node:path";

// Shared API examples live beside frontend/ in this monorepo.
const repositoryRoot = path.resolve(__dirname, "..");
const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  // Local artwork is pre-sized and served by the web service as static assets.
  images: { unoptimized: true },
  turbopack: { root: repositoryRoot },
  outputFileTracingRoot: repositoryRoot,
};

export default nextConfig;
