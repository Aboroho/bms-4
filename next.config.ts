import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: { cpus: 1 },
  allowedDevOrigins: ["*.e2b.app", "localhost", "127.0.0.1"],
  /**
   * The performance suite can build a React profiling bundle. React strips the
   * `<Profiler onRender>` callback from normal production builds, so the
   * profiler run aliases `react-dom` to its profiling entry. Ordinary builds are
   * untouched because the flag is only set by `scripts/perf/browser.mjs
   * --profiler`.
   */
  webpack: (config) => {
    if (process.env.NEXT_PUBLIC_PERF_PROFILER === "1") {
      config.resolve.alias = {
        ...config.resolve.alias,
        "react-dom$": "react-dom/profiling",
      };
    }
    return config;
  },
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
