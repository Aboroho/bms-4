import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { signIn } from './helpers';
import { customRoleUser } from './helpers/auth';
import { seedStoresDb } from './helpers/db';
import { ensureRegularProduct } from './helpers/fixtures';
import { createShippingOrder } from './helpers/ui';

/**
 * Global search interaction contract.
 *
 * The topbar search button used to be a link to the /search page, so every
 * search was a full navigation and necessarily lit up the app-wide
 * NavigationProgress bar. Search must now be local to the dialog: submitting
 * shows a small loading indicator inside the search surface, results replace
 * it, the URL never changes, and the global progress bar never activates.
 * These cases run on both projects (desktop modal, mobile full-screen
 * dialog) with a delayed server-action round trip so the local loading state
 * is observable in a real browser.
 */

const SEARCH_BUTTON = 'Search orders and products';
const PLACEHOLDER = 'Phone, order number, SKU or product name';

function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

async function openSearch(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: SEARCH_BUTTON }).click({ timeout: 5000 });
  const surface = page.getByRole('dialog');
  await expect(surface).toBeVisible();
  await expect(page.getByPlaceholder(PLACEHOLDER)).toBeVisible();
  return surface;
}

/** Holds server-action POSTs briefly so the local loading state can be observed. */
async function delaySearchActions(page: Page): Promise<() => Promise<void>> {
  const handler = async (route: Route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.headers()['next-action']) {
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    await route.continue();
  };
  await page.route('**/*', handler);
  return () => page.unroute('**/*', handler);
}

async function sawLocalLoading(page: Page, surface: Locator, ms = 2500): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if ((await surface.getByRole('status').count()) > 0) return true;
    await page.waitForTimeout(40);
  }
  return false;
}

async function sampleProgressDuring(page: Page, action: () => Promise<void>, ms = 3200): Promise<string[]> {
  const sampling = page.evaluate(async (duration) => {
    const phases: string[] = [];
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const tick = () => {
        const el = document.querySelector('[data-navigation-progress]');
        if (el) phases.push(el.getAttribute('data-navigation-progress') ?? '');
        if (performance.now() - start < duration) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return phases;
  }, ms);
  await action();
  return sampling;
}

async function submitAndObserve(page: Page, surface: Locator): Promise<void> {
  const removeDelay = await delaySearchActions(page);
  try {
    const phasesPromise = sampleProgressDuring(page, async () => {
      await surface.getByRole('button', { name: 'Search', exact: true }).click({ timeout: 5000 });
    });
    expect(await sawLocalLoading(page, surface), 'no local loading indicator appeared').toBe(true);
    const phases = await phasesPromise;
    expect(phases, 'global navigation progress activated during search').not.toContain('loading');
  } finally {
    await removeDelay();
  }
}

test.describe('global search dialog', () => {
  test('desktop: topbar search opens a wide modal without navigating', async ({ page }) => {
    test.skip(isPhone(page), 'desktop modal only');
    await signIn(page);
    await page.goto('/orders');

    const surface = await openSearch(page);

    expect(page.url()).toContain('/orders');
    const box = await surface.boundingBox();
    expect(box?.width ?? 0, 'desktop search modal must be substantially wider than the default dialog').toBeGreaterThanOrEqual(850);
    await expect(surface.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
    // The entry point is a button that opens the dialog, not a link to /search.
    await expect(page.getByRole('link', { name: SEARCH_BUTTON })).toHaveCount(0);
  });

  test('desktop and mobile: submitting shows local loading, then a compact empty state, without global progress', async ({ page }) => {
    await signIn(page);
    await page.goto('/orders');
    const surface = await openSearch(page);

    await page.getByPlaceholder(PLACEHOLDER).fill('0000-no-such-match');
    await submitAndObserve(page, surface);

    await expect(surface.getByText(/no exact match/i)).toBeVisible();
    expect(page.url()).toContain('/orders');
  });

  test('desktop: exact SKU finds the product inside the modal', async ({ page }) => {
    test.skip(isPhone(page), 'desktop modal only');
    const product = await ensureRegularProduct();
    await signIn(page);
    await page.goto('/orders');
    const surface = await openSearch(page);

    await page.getByPlaceholder(PLACEHOLDER).fill(product.sku);
    await surface.getByRole('button', { name: 'Search', exact: true }).click({ timeout: 5000 });

    await expect(surface.getByText(product.title).first()).toBeVisible({ timeout: 15000 });
    expect(page.url()).toContain('/orders');
  });

  test('desktop: exact phone number finds the order inside the modal', async ({ page }) => {
    test.skip(isPhone(page), 'desktop modal only');
    const product = await ensureRegularProduct();
    const stores = await seedStoresDb();
    const main = stores.find((store) => store.code === 'MAIN');
    if (!main) throw new Error('seeded MAIN store missing');
    const phone = `017${String(Date.now()).slice(-8)}`;

    await signIn(page);
    await createShippingOrder(page, {
      storeName: main.name,
      sku: product.sku,
      productTitle: product.title,
      quantity: 1,
      phone,
      customerName: 'Search Probe',
    });

    await page.goto('/orders');
    const surface = await openSearch(page);
    await page.getByPlaceholder(PLACEHOLDER).fill(phone);
    await surface.getByRole('button', { name: 'Search', exact: true }).click({ timeout: 5000 });

    // The order card renders the code in both its mobile and desktop
    // layouts; only the desktop one is visible at this viewport.
    await expect(surface.getByText(/ORD-/).locator('visible=true').first()).toBeVisible({ timeout: 15000 });
    expect(page.url()).toContain('/orders');
  });

  test('desktop: pressing Escape closes the modal', async ({ page }) => {
    test.skip(isPhone(page), 'desktop modal only');
    await signIn(page);
    await page.goto('/orders');
    await openSearch(page);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('mobile: search opens as a full-screen dialog with pinned controls and a reachable close button', async ({ page }) => {
    test.skip(!isPhone(page), 'mobile full-screen dialog only');
    await signIn(page);
    await page.goto('/orders');
    const viewport = page.viewportSize()!;
    await page.getByRole('button', { name: SEARCH_BUTTON }).tap({ timeout: 5000 });

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // No bottom-sheet chrome left: no draggable sheet element anywhere.
    await expect(page.locator('[data-draggable-bottom-sheet]')).toHaveCount(0);

    // The frame occupies the whole viewport: pinned to the very top and as
    // tall as the screen, with no rounding. The dialog's open animation (a
    // short zoom) can still be settling when it first reports visible —
    // mid-flight frames measured y≈1.6px and height≈99.6% and flaked these
    // pins — so the geometry is polled until the animation lands.
    await expect.poll(async () => (await dialog.boundingBox())?.x ?? 999, { timeout: 2_000 }).toBeLessThanOrEqual(1);
    await expect.poll(async () => (await dialog.boundingBox())?.y ?? 999, { timeout: 2_000 }).toBeLessThanOrEqual(2);
    await expect.poll(async () => (await dialog.boundingBox())?.height ?? 0, { timeout: 2_000 }).toBeGreaterThanOrEqual(viewport.height - 2);
    await expect.poll(async () => (await dialog.boundingBox())?.width ?? 0, { timeout: 2_000 }).toBeGreaterThanOrEqual(viewport.width - 2);

    // The search field is pinned at the top of the frame and focused; the
    // close button is visible in the frame corner ABOVE the field.
    const input = page.getByPlaceholder(PLACEHOLDER);
    await expect(input).toBeVisible();
    const closeBox = await page.getByRole('button', { name: 'Close' }).boundingBox();
    const inputBox = await input.boundingBox();
    expect(closeBox).not.toBeNull();
    expect(closeBox?.y ?? 999, 'close button must sit above the search field').toBeLessThan(inputBox?.y ?? 0);

    const focused = await input.evaluate((el) => document.activeElement === el);
    expect(focused, 'search field should receive focus when the dialog opens').toBe(true);

    // Closing is a plain button tap: the dialog disappears and the page is
    // interactive again. There is no handle to drag and nothing to collapse.
    await page.getByRole('button', { name: 'Close' }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Orders' }).first()).toBeVisible();
  });

  test('a user without order or inventory access sees the access message', async ({ page }) => {
    // A user with some screen access (so the shell renders) but neither
    // orders.view nor inventory.view: search itself must be forbidden.
    // (A role with no screens at all never reaches the shell/topbar.)
    const user = await customRoleUser('Search Restricted', ['customers.view']);
    await signIn(page, { identifier: user.identifier, password: user.password });

    const surface = await openSearch(page);
    await page.getByPlaceholder(PLACEHOLDER).fill('01712345678');
    await surface.getByRole('button', { name: 'Search', exact: true }).click({ timeout: 5000 });

    await expect(surface.getByText(/no search access/i)).toBeVisible({ timeout: 15000 });
  });
});
