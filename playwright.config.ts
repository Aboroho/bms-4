import { defineConfig, devices } from '@playwright/test';

/**
 * Real-browser E2E (Stages 2–7 of the business-workflow audit).
 *
 * The Chromium binary comes from @sparticuz/chromium (npm-hosted, no CDN
 * download) with the AL2023 shared libraries extracted to /tmp/al2023/lib by
 * scripts/e2e-browser.mjs. Firefox/WebKit projects are opt-in via
 * E2E_EXTRA_BROWSERS=1 because their binaries ship from the Playwright CDN,
 * which this environment cannot reach — CI with CDN access can enable them.
 *
 * Run via `npm run test:e2e:browser`. Filtering:
 *   npx playwright test --grep @orders        (tag filter)
 *   E2E_PROJECT=mobile npx playwright test   (single viewport project)
 */
const CHROMIUM = process.env.E2E_CHROMIUM ?? '/tmp/chromium';
const AL_LIBS = process.env.E2E_AL_LIBS ?? '/tmp/al2023/lib';

const chromiumLaunch = {
  executablePath: CHROMIUM,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: AL_LIBS },
};

const extraBrowsers = process.env.E2E_EXTRA_BROWSERS === '1';

const projects: Parameters<typeof defineConfig>[0]['projects'] = [
  { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions: chromiumLaunch } },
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
      launchOptions: chromiumLaunch,
    },
  },
];

if (extraBrowsers) {
  projects.push(
    { name: 'firefox', use: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: {} } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  );
}

const onlyProject = process.env.E2E_PROJECT;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  use: {
    baseURL: process.env.E2E_BASE ?? 'http://127.0.0.1:3100',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: chromiumLaunch,
  },
  outputDir: 'test-results',
  projects: onlyProject ? projects.filter((p) => p.name === onlyProject) : projects,
});
