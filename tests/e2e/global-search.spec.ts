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
 * NavigationProgress bar. Search must now be local to the dialog/sheet:
 * submitting shows a small loading indicator inside the search surface,
 * results replace it, the URL never changes, and the global progress bar
 * never activates. These cases run on both projects (desktop modal, mobile
 * bottom sheet) with a delayed server-action round trip so the local
 * loading state is observable in a real browser.
 */

const SEARCH_BUTTON = 'Search orders and products';
const PLACEHOLDER = 'Phone, order number or SKU';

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

  test('mobile: search opens as a near-full-screen sheet with the field below the header', async ({ page }) => {
    test.skip(!isPhone(page), 'mobile sheet only');
    await signIn(page);
    await page.goto('/orders');
    await page.getByRole('button', { name: SEARCH_BUTTON }).tap({ timeout: 5000 });

    const sheet = page.locator('[data-draggable-bottom-sheet]');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full');

    // The sheet slides up on open; wait for it to settle at the top.
    await expect
      .poll(async () => (await sheet.boundingBox())?.y ?? 999, { timeout: 5000 })
      .toBeLessThanOrEqual(44);
    const box = await sheet.boundingBox();
    expect(box?.height ?? 0, 'mobile search sheet must use nearly the whole viewport height').toBeGreaterThanOrEqual(800);

    const input = page.getByPlaceholder(PLACEHOLDER);
    await expect(input).toBeVisible();
    const closeBox = await page.getByRole('button', { name: 'Close bottom sheet' }).boundingBox();
    const inputBox = await input.boundingBox();
    expect(closeBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    expect(closeBox?.y ?? 999, 'close button must sit in the pinned header above the search field').toBeLessThan(inputBox?.y ?? 0);

    const focused = await input.evaluate((el) => document.activeElement === el);
    expect(focused, 'search field should receive focus when the sheet opens').toBe(true);
  });

  test('mobile: dragging the handle down repeatedly dismisses the search sheet', async ({ page }) => {
    test.skip(!isPhone(page), 'mobile sheet only');
    await signIn(page);
    await page.goto('/orders');
    await page.getByRole('button', { name: SEARCH_BUTTON }).tap({ timeout: 5000 });
    const sheet = page.locator('[data-draggable-bottom-sheet]');
    await expect(sheet).toBeVisible();

    const dragDown = async (dy: number) => {
      const handleBox = await page.getByRole('button', { name: /expand bottom sheet|collapse bottom sheet/i }).boundingBox();
      if (!handleBox) throw new Error('search sheet handle is not visible');
      const cx = handleBox.x + handleBox.width / 2;
      const cy = handleBox.y + handleBox.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(cx, cy + (dy * i) / 12);
        await page.waitForTimeout(25);
      }
      await page.mouse.up();
      await page.waitForTimeout(500);
    };

    // Let the enter animation settle: Vaul owns pointer events on the
    // content while it animates in (~500ms), so a drag started mid-enter
    // never reaches the handle.
    await page.waitForTimeout(700);
    await dragDown(240);
    // First downward drag from full height collapses to the default height
    // (and dismisses the keyboard session from the autofocused field).
    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
    await dragDown(260);
    await expect(sheet).toHaveCount(0);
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
