import { defineConfig, devices } from '@playwright/test';

/**
 * Real-browser E2E (Stage 8). The Chromium binary comes from
 * @sparticuz/chromium (npm-hosted, no CDN download) with the AL2023 shared
 * libraries extracted to /tmp/al2023/lib by scripts/e2e-browser.mjs.
 * Run via `npm run test:e2e:browser` — it starts the disposable database,
 * builds, serves, runs both viewport projects, then tears everything down.
 */
const CHROMIUM = process.env.E2E_CHROMIUM ?? '/tmp/chromium';
const AL_LIBS = process.env.E2E_AL_LIBS ?? '/tmp/al2023/lib';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE ?? 'http://127.0.0.1:3100',
    headless: true,
    launchOptions: {
      executablePath: CHROMIUM,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      env: { ...process.env, LD_LIBRARY_PATH: AL_LIBS },
    },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    /*
     * Explicit mobile emulation instead of devices['iPhone 13']: that preset
     * sets defaultBrowserType 'webkit', which hangs when the only browser is
     * the npm-hosted Chromium.
     */
    {
      name: 'mobile',
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      },
    },
  ],
});
