import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false },
  // Dev only: let the cloud preview hosts load dev chunks (HMR and client bundles).
  allowedDevOrigins: ["*.freebuff.site", "*.agent37.app"],
  transpilePackages: ["@autopilot/sdk", "@autopilot/keeper"],
  // Keep one @stellar/stellar-sdk copy on the server: the SDK package and the API routes
  // must share the same Transaction class, or prepareTransaction's instanceof check fails.
  serverExternalPackages: ["better-sqlite3", "@stellar/stellar-sdk"],
  // The API routes and the /app page read the public deployment file from the repo root.
  // Include it in each serverless bundle, since it is outside the apps/web project directory.
  outputFileTracingIncludes: {
    "/api/**": ["../../deployments/testnet.json"],
    "/app": ["../../deployments/testnet.json"],
    "/app/**": ["../../deployments/testnet.json"],
    "/keepers": ["../../deployments/testnet.json"],
  },
  // Keep the old video URLs working after the rename to demo.mp4 and demo.jpg.
  async rewrites() {
    return [
      { source: "/brag.mp4", destination: "/demo.mp4" },
      { source: "/brag.jpg", destination: "/demo.jpg" },
    ];
  },
  // Workspace packages use ESM ".js" specifiers that point to ".ts" sources.
  webpack(config) {
    config.resolve = config.resolve ?? {};
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },
};

export default nextConfig;
