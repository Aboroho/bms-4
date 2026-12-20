import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: { cpus: 1 },
  allowedDevOrigins: ["*.e2b.app", "localhost", "127.0.0.1"],
  /**
   * The courier payment feature used to live at `/payments`. Old bookmarks and
   * external links are forwarded to the canonical `/courier-payment` route;
   * `/payment` is never a route of this application.
   */
  async redirects() {
    return [
      { source: "/payments", destination: "/courier-payment", permanent: true },
      { source: "/payments/:id", destination: "/courier-payment/:id", permanent: true },
    ];
  },
};

export default nextConfig;
