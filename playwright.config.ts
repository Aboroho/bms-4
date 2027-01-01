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

/**
 * Traces, screencast frames and failure artifacts stream to disk WHILE tests
 * run. Writing them inside the repository used to trigger dev-server Fast
 * Refresh rebuilds mid-test, so the orchestrator points E2E_ARTIFACTS_DIR
 * outside the project tree — and to a DISTINCT subdirectory per Playwright
 * phase: with one shared directory every phase wiped the previous phase's
 * results.json, HTML report and failure traces, leaving an early phase's
 * failure undiagnosable. A manual `playwright test` keeps the in-repo
 * defaults (git-ignored).
 */
const artifactDir = process.env.E2E_ARTIFACTS_DIR ?? 'test-results';

/*
 * `outputDir` holds per-test folders named "<file>-<title>-<project>" plus the
 * retry counts, and Playwright pre-creates numbered slots for every project.
 * Sorting the project names puts the (single-digit) real projects before the
 * negative retry slots, so they don't collide lexicographically.
 */
const orderedProjects = [...projects].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: [
    ['list'],
    ['html', { outputFolder: `${artifactDir}/html-report`, open: 'never' }],
    ['json', { outputFile: `${artifactDir}/results.json` }],
  ],
  use: {
    baseURL: process.env.E2E_BASE ?? 'http://127.0.0.1:3100',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: chromiumLaunch,
  },
  /*
   * Per-test folders live under `${artifactDir}/results`, the HTML report NEXT
   * to it. Inside the same folder the HTML reporter refuses to run ("output
   * folder clashes with the tests output folder") and the report was silently
   * never generated.
   */
  outputDir: `${artifactDir}/results`,
  projects: orderedProjects.filter((p) => !onlyProject || p.name === onlyProject),
});
