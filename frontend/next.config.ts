import type { NextConfig } from "next";
import path from "node:path";

// Shared API examples live beside frontend/ in this monorepo.
const repositoryRoot = path.resolve(__dirname, "..");
const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  turbopack: { root: repositoryRoot },
  outputFileTracingRoot: repositoryRoot,
};

export default nextConfig;
