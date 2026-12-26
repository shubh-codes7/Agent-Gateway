import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // We use plain request-time rendering everywhere (dashboards read live data),
  // so Cache Components is switched off to keep things simple.
  cacheComponents: false,
  serverExternalPackages: ["@electric-sql/pglite", "@electric-sql/pglite-pgvector", "pg"],
};

export default nextConfig;
