import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Anchor workspace one level up has its own lockfile; build from this folder.
  turbopack: {
    root: process.cwd(),
    // @anchor-lang/core mentions `fs` for its Node-only wallet; give the browser an empty stub.
    resolveAlias: { fs: { browser: "./src/lib/empty.ts" } },
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "coin-images.coingecko.com" },
      { protocol: "https", hostname: "assets.coingecko.com" },
    ],
  },
};

export default nextConfig;
