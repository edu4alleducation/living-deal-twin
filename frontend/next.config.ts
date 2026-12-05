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
  webpack(config, { dev, isServer }) {
    if (dev && !isServer) {
      // Keep this workaround local to the development client bundle; shared
      // dependencies and production builds retain their original behaviour.
      config.module.rules.push({
        test: /[\\/]mini-css-extract-plugin[\\/]hmr[\\/]hotModuleReplacement\.js$/,
        enforce: "post",
        use: [path.resolve(__dirname, "scripts/safe-css-hmr-loader.cjs")],
      });
    }
    return config;
  },
};

export default nextConfig;
