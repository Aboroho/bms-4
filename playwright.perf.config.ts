import { defineConfig, devices } from '@playwright/test';

/**
 * Browser performance run. Same npm-hosted Chromium as the E2E suite; the
 * orchestrator (`scripts/perf/browser.mjs`) starts the disposable database and
 * the production server, then points this config at it through E2E_BASE.
 */
const CHROMIUM = process.env.E2E_CHROMIUM ?? '/tmp/chromium';
const AL_LIBS = process.env.E2E_AL_LIBS ?? '/tmp/al2023/lib';

const chromiumLaunch = {
  executablePath: CHROMIUM,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: AL_LIBS },
};

export default defineConfig({
  testDir: 'tests/perf/browser',
  timeout: 25 * 60_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['json', { outputFile: 'perf-artifacts/playwright-results.json' }]],
  use: {
    baseURL: process.env.E2E_BASE,
    // Bound every action: the default is "no explicit timeout", so a covered
    // mobile button would otherwise burn the whole test budget.
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions: chromiumLaunch },
    },
    {
      name: 'mobile',
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        defaultBrowserType: 'chromium',
        launchOptions: chromiumLaunch,
      },
    },
  ],
});
