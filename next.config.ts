import type { NextConfig } from "next";

/**
 * Optional build-parallelism cap for constrained builders. Unset (the
 * normal case) lets Next.js choose its own worker count; set
 * `NEXT_BUILD_CPUS` (integer 1–32, Docker build arg — never a runtime
 * setting) only when the default exhausts memory on a small builder.
 * Invalid values are ignored with a warning rather than failing the build.
 */
const buildCpus = ((): number | undefined => {
  const raw = process.env.NEXT_BUILD_CPUS?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 32) return parsed;
  console.warn(`[next.config] Ignoring invalid NEXT_BUILD_CPUS=${JSON.stringify(raw)} (expected an integer 1–32).`);
  return undefined;
})();

const nextConfig: NextConfig = {
  output: "standalone",
  /**
   * The Prisma client here is the WASM query compiler build. Next's file tracer
   * copies `node_modules/.prisma/client/*.js` but drops `query_compiler_bg.wasm`,
   * so a standalone server starts and then fails on the first query with
   * ENOENT. Trace the whole client directory into every route instead of
   * fixing it up by hand after each build.
   */
  outputFileTracingIncludes: {
    "/**/*": ["./node_modules/.prisma/client/**/*"],
  },
  experimental: { ...(buildCpus !== undefined ? { cpus: buildCpus } : {}) },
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
