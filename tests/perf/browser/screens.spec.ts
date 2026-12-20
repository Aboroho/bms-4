import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { signIn } from '../../e2e/helpers';
import {
  installCommitProfiler,
  installMetrics,
  readMetrics,
  resetCommitCapture,
  resetEventCapture,
  resetReactProfiler,
  type BrowserMetrics,
} from './instrumentation';

/**
 * Browser performance run (desktop and mobile projects).
 *
 * One serial test per project: sign in once, then measure cold (HTTP cache
 * disabled) and warm (cache enabled, second visit) loads for every audited
 * screen, a client-side route transition, and the product picker interaction.
 *
 * The orchestrator (`scripts/perf/browser.mjs`) starts a disposable PostgreSQL
 * with the development seed plus synthetic volume, serves the production build
 * on 127.0.0.1:3101 and points this spec at it via E2E_BASE.
 */

type ScreenResult = {
  name: string;
  url: string;
  condition: 'cold' | 'warm';
  status: 'measured' | 'not-applicable' | 'failed';
  note?: string;
  metrics?: BrowserMetrics;
  wallMs: number;
};

type TransitionResult = {
  name: string;
  from: string;
  to: string;
  status: 'measured' | 'failed';
  note?: string;
  wallMs: number;
  rscRequests: number;
  metrics: BrowserMetrics;
};

const results: ScreenResult[] = [];
const transitions: TransitionResult[] = [];
let interactionClickMode: string | null = null;
let interaction: {
  name: string;
  status: 'measured' | 'failed';
  note?: string;
  clickMode?: string | null;
  wallMs: number;
  requestsDuringInteraction: number;
  metrics: BrowserMetrics;
} | null = null;
const setupNotes: string[] = [];

let ids: Record<string, string | null> = {};

async function loadIds() {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error('E2E_DATABASE_URL is required');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const one = async (sql: string) => (await client.query(sql)).rows[0]?.id ?? null;
    ids = {
      order: await one(`SELECT id FROM "Order" WHERE status = 'PENDING' ORDER BY "createdAt" DESC LIMIT 1`),
      orderCode: await one(`SELECT code AS id FROM "Order" WHERE status = 'PENDING' ORDER BY "createdAt" DESC LIMIT 1`),
      product: await one(`SELECT id FROM "Product" WHERE status = 'ACTIVE' ORDER BY "createdAt" DESC LIMIT 1`),
      stockItem: await one(`SELECT id FROM "StockItem" WHERE "isActive" = true ORDER BY id LIMIT 1`),
      purchase: await one(`SELECT id FROM "Purchase" ORDER BY "createdAt" DESC LIMIT 1`),
      payment: await one(`SELECT id FROM "CourierPayment" ORDER BY "createdAt" DESC LIMIT 1`),
      customer: await one(`SELECT id FROM "Customer" ORDER BY "createdAt" DESC LIMIT 1`),
    };
  } finally {
    await client.end();
  }
}

/**
 * Bounded settle. `networkidle` is not used: some dashboard widgets poll, so on
 * mobile it can wait for the full timeout on every navigation and starve the
 * suite. `load` + a short paint window is deterministic and comparable across
 * screens; long-lived polls are reported as request counts instead.
 */
async function settle(page: import('@playwright/test').Page) {
  await page.waitForLoadState('load', { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(700);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms)),
  ]);
}

const artifactDir = resolve(process.cwd(), 'perf-artifacts');
function writeArtifact(project: string) {
  mkdirSync(artifactDir, { recursive: true });
  writeFileSync(
    resolve(artifactDir, `browser-${project}${process.env.PERF_ARTIFACT_SUFFIX ?? ''}.json`),
    JSON.stringify({ project, generatedAt: new Date().toISOString(), setup: setupNotes, screens: results, transitions, interaction }, null, 2),
  );
}

async function measureScreen(
  page: import('@playwright/test').Page,
  name: string,
  path: string,
  condition: 'cold' | 'warm',
  project: string,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  resetEventCapture();
  await resetReactProfiler(page);
  await resetCommitCapture(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: condition === 'cold' });
  const started = Date.now();
  try {
    const response = await withTimeout(page.goto(path, { waitUntil: 'domcontentloaded', timeout: 45_000 }), 60_000, `${name} navigation`);
    await withTimeout(settle(page), 45_000, `${name} settle`);
    const metrics = await readMetrics(page, response?.status() ?? null);
    results.push({ name, url: path, condition, status: 'measured', metrics, wallMs: Date.now() - started });
    console.info(`[browser-perf] ${condition} ${name} ${Date.now() - started}ms status=${response?.status()}`);
    writeArtifact(project);
  } catch (error) {
    results.push({
      name,
      url: path,
      condition,
      status: 'failed',
      note: error instanceof Error ? error.message.slice(0, 300) : String(error),
      wallMs: Date.now() - started,
    });
    console.info(`[browser-perf] ${condition} ${name} FAILED ${Date.now() - started}ms ${error instanceof Error ? error.message.slice(0, 120) : ''}`);
    writeArtifact(project);
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function measureTransition(
  page: import('@playwright/test').Page,
  name: string,
  click: () => Promise<void>,
): Promise<void> {
  resetEventCapture();
  await resetReactProfiler(page);
  await resetCommitCapture(page);
  const from = page.url();
  let rscRequests = 0;
  const onRequest = (request: import('@playwright/test').Request) => {
    if (request.url().includes('_rsc=')) rscRequests += 1;
  };
  page.on('request', onRequest);
  const started = Date.now();
  try {
    await click();
    await page.waitForLoadState('load', { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(600);
    const metrics = await readMetrics(page, 200);
    transitions.push({
      name,
      from,
      to: page.url(),
      status: 'measured',
      wallMs: Date.now() - started,
      rscRequests,
      metrics,
    });
  } catch (error) {
    transitions.push({
      name,
      from,
      to: page.url(),
      status: 'failed',
      note: error instanceof Error ? error.message.slice(0, 300) : String(error),
      wallMs: Date.now() - started,
      rscRequests,
      metrics: await readMetrics(page, null).catch(() => null as unknown as BrowserMetrics),
    });
  } finally {
    page.off('request', onRequest);
  }
}

test.describe.configure({ mode: 'serial' });

test('browser performance screens', async ({ page }, testInfo) => {
  test.setTimeout(30 * 60_000);
  await installMetrics(page);
  await installCommitProfiler(page);
  await loadIds();
  setupNotes.push(`ids: ${JSON.stringify(ids)}`);
  await signIn(page);

  const screens: Array<{ name: string; path: string | null }> = [
    { name: 'dashboard', path: '/overview' },
    { name: 'order list', path: '/orders' },
    { name: 'order detail', path: ids.order ? `/orders/${ids.order}` : null },
    { name: 'order create', path: '/orders/new' },
    { name: 'product list', path: '/products' },
    { name: 'product detail', path: ids.product ? `/products/${ids.product}` : null },
    { name: 'inventory list', path: '/inventory' },
    { name: 'inventory movements', path: ids.stockItem ? `/inventory/variants/${ids.stockItem}/movements` : null },
    { name: 'rack management', path: '/inventory/racks' },
    { name: 'rack pending', path: '/inventory/racks/pending' },
    { name: 'ready parcel', path: '/inventory/racks/ready-parcel' },
    { name: 'purchase list', path: '/purchases' },
    { name: 'purchase receiving', path: ids.purchase ? `/purchases/${ids.purchase}` : null },
    { name: 'courier payment list', path: '/courier-payment' },
    { name: 'courier payment detail', path: ids.payment ? `/courier-payment/${ids.payment}` : null },
    { name: 'reports', path: '/reports' },
    { name: 'customer list', path: '/customers' },
    { name: 'customer detail', path: ids.customer ? `/customers/${ids.customer}` : null },
    { name: 'notifications', path: '/notifications' },
    { name: 'activity', path: '/activity' },
  ];

  for (const screen of screens) {
    if (!screen.path) {
      results.push({ name: screen.name, url: '', condition: 'cold', status: 'not-applicable', note: 'No fixture row in the seeded database', wallMs: 0 });
      continue;
    }
    await measureScreen(page, screen.name, screen.path, 'cold', testInfo.project.name);
    await measureScreen(page, screen.name, screen.path, 'warm', testInfo.project.name);
  }

  // Client-side transitions (warm router) on the two highest-traffic flows.
  await page.goto('/overview', { waitUntil: 'load' });
  await settle(page);
  await measureTransition(page, 'overview → order list', async () => {
    await page.getByRole('link', { name: 'Orders', exact: true }).first().click();
    await page.waitForURL(/\/orders(\?|$)/, { timeout: 30_000 });
  });
  if (ids.orderCode) {
    await measureTransition(page, 'order list → order detail', async () => {
      await page.getByRole('link', { name: new RegExp(ids.orderCode as string) }).first().click();
      await page.waitForURL(new RegExp(`/orders/${ids.order}`), { timeout: 30_000 });
    });
  }

  // Product picker interaction on the order form.
  await page.goto('/orders/new', { waitUntil: 'load' });
  await settle(page);
  resetEventCapture();
  await resetReactProfiler(page);
  await resetCommitCapture(page);
  let requestsDuringInteraction = 0;
  const counter = () => {
    requestsDuringInteraction += 1;
  };
  page.on('request', counter);
  const interactionStart = Date.now();
  try {
    // Mobile keeps a sticky action bar and a navigation drawer over the form, so
    // a pointer click can be intercepted even though the button is visible.
    // Fall back to a DOM click in that case and record which path was used.
    await page.keyboard.press('Escape').catch(() => {});
    const addProducts = page.getByRole('button', { name: 'Add products' }).first();
    await addProducts.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
    const clickMode = await addProducts
      .click({ timeout: 8_000 })
      .then(() => 'pointer')
      .catch(async () => {
        await addProducts.evaluate((element) => (element as HTMLElement).click());
        return 'dom-fallback';
      });
    interactionClickMode = clickMode;
    const search = page.getByLabel('Search products');
    await search.waitFor({ state: 'visible', timeout: 20_000 });
    await search.fill('Perf');
    await page.waitForTimeout(1_200);
    await page.locator('[role="dialog"]').first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
    interaction = {
      name: 'product picker open + search',
      status: 'measured',
      clickMode: interactionClickMode,
      wallMs: Date.now() - interactionStart,
      requestsDuringInteraction,
      metrics: await readMetrics(page, 200),
    };
  } catch (error) {
    interaction = {
      name: 'product picker open + search',
      status: 'failed',
      note: error instanceof Error ? error.message.slice(0, 300) : String(error),
      clickMode: interactionClickMode,
      wallMs: Date.now() - interactionStart,
      requestsDuringInteraction,
      metrics: await readMetrics(page, null),
    };
  } finally {
    page.off('request', counter);
  }

  writeArtifact(testInfo.project.name);

  // A 5xx or an uncaught page error is a product failure, not a perf datapoint.
  const serverFailures = results.filter((result) => (result.metrics?.responseStatus ?? 0) >= 500);
  expect(serverFailures.map((result) => result.name)).toEqual([]);
  expect(results.some((result) => result.status === 'measured')).toBe(true);
});
