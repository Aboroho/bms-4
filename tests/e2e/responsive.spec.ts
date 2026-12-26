import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';
import { seededIdentity } from './helpers/auth';
import { ensureRegularProduct, grantOpeningStock } from './helpers/fixtures';
import { seedStoresDb } from './helpers/db';
import { createShippingOrder } from './helpers/ui';

/**
 * Geometry rather than pixels.
 *
 * The screenshots in `docs/ui-ux-responsive-*.md` show what the pages look
 * like; these assertions protect the rules that made them readable, because a
 * class name changing by hand is otherwise invisible until someone opens the
 * app on a phone:
 *
 *   - nothing pushes the page sideways (one overflow is enough to make every
 *     fixed bar scroll along with the content on iOS),
 *   - operational text never drops below 12 px,
 *   - touch targets are at least 40 px on the shorter side,
 *   - money inside a summary card stays inside that card.
 *
 * Runs on both the desktop (1280) and mobile (390, touch) projects. Both
 * projects run every case: the point is that the layout is correct at *each*
 * viewport, not that one of them happens to look right.
 */

const PHONE_WIDTH = 640;

/** Pages the layout work covered, each with the heading that proves it painted. */
const ROUTES: Array<[path: string, heading: RegExp]> = [
  ['/orders', /orders/i],
  ['/orders/new', /create order/i],
  ['/customers', /customers/i],
  ['/inventory', /inventory/i],
  ['/reports', /reports/i],
  ['/search', /search/i],
];

/*
 * The dev seed creates no orders, so the order-detail cases create their own
 * through the real form (the same helper the orders specs use). A hardcoded id
 * only worked on a database that happened to hold perf-seed rows, which made
 * these two cases fail on every fresh E2E database.
 */
let orderId: string;

async function isPhone(page: Page) {
  const width = page.viewportSize()?.width ?? 1280;
  return width < PHONE_WIDTH;
}

async function openRoute(page: Page, path: string, heading: RegExp) {
  const response = await page.goto(path);
  expect(response?.status(), `${path} should not 5xx`).toBeLessThan(500);
  await expect(page.locator('main').getByRole('heading', { name: heading }).first()).toBeVisible();
}

test.describe('@responsive layout geometry', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await browser.newPage();
    await signIn(page, await seededIdentity('admin'));
    const stores = await seedStoresDb();
    const main = stores.find((store) => store.code === 'MAIN')!;
    const product = await ensureRegularProduct({ price: 900 });
    await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 5, unitCost: 400, title: product.title, sku: product.sku });
    orderId = await createShippingOrder(page, {
      storeName: main.name,
      sku: product.sku,
      productTitle: product.title,
      quantity: 1,
      phone: `018${Date.now().toString().slice(-8)}`.slice(0, 11),
      customerName: 'E2E Layout Buyer',
    });
    await page.close();
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  for (const [path, heading] of ROUTES) {
    test(`${path} never scrolls sideways`, async ({ page }) => {
      await openRoute(page, path, heading);
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollWidth - doc.clientWidth;
      });
      // One pixel of rounding is tolerated; a real overflow is tens of pixels.
      expect(overflow, `${path} overflows by ${overflow}px`).toBeLessThanOrEqual(1);
    });
  }

  test('order detail never scrolls sideways', async ({ page }) => {
    await page.goto(`/orders/${orderId}`);
    await expect(page.locator('main').getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('no operational text is smaller than 12px', async ({ page }) => {
    for (const [path, heading] of ROUTES) {
      await openRoute(page, path, heading);
      const tiny = await page.evaluate(() => {
        const findings: string[] = [];
        for (const el of Array.from(document.querySelectorAll('p,span,td,th,label,li,dt,dd,div'))) {
          if (el.children.length > 0) continue;
          const text = (el.textContent ?? '').trim();
          if (text.length < 2) continue;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (parseFloat(style.fontSize) < 12) findings.push(`${parseFloat(style.fontSize)}px: ${text.slice(0, 30)}`);
        }
        return findings.slice(0, 5);
      });
      expect(tiny, `${path} has text below 12px`).toEqual([]);
    }
  });

  test('primary controls are at least 40px on their short side', async ({ page }, testInfo) => {
    // A mouse pointer has no finger-sized contact patch; this is a touch rule.
    test.skip(!testInfo.project.name.includes('mobile'), 'touch-target rule applies to the phone project');
    await openRoute(page, '/orders', /orders/i);
    const small = await page.evaluate(() => {
      const findings: string[] = [];
      for (const el of Array.from(document.querySelectorAll('button, a')) as HTMLElement[]) {
        const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
        // The skip link is a keyboard affordance, not a tap target.
        if (!label || /skip to content/i.test(label)) continue;
        // Screen-reader-only affordances have no visual box to aim at.
        if (el.classList.contains('sr-only') || el.querySelector('.sr-only')) continue;
        // Deliberate product exemption (globals.css): the two action-dense
        // order screens opt out of touch inflation via [data-compact-controls]
        // so their toolbars keep desktop geometry on phones. The exemption
        // covers buttons/[role=button] only — links are still measured.
        if ((el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') && el.closest('[data-compact-controls]')) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.width < 40 || rect.height < 40) findings.push(`${Math.round(rect.width)}x${Math.round(rect.height)}: ${label.slice(0, 30)}`);
      }
      return findings.slice(0, 6);
    });
    expect(small, 'tap targets under 40px').toEqual([]);
  });

  test('summary-card money stays inside its card', async ({ page }) => {
    await openRoute(page, '/reports', /reports/i);
    const spill = await page.evaluate(() => {
      const findings: string[] = [];
      for (const card of Array.from(document.querySelectorAll('main .rounded-2xl'))) {
        const value = card.querySelector('p.tabular, p[class*="tabular"]');
        if (!value) continue;
        if (value.scrollWidth > value.clientWidth + 1) findings.push((value.textContent ?? '').slice(0, 24));
      }
      return findings;
    });
    expect(spill).toEqual([]);
  });

  test('the order list uses one card layout per viewport', async ({ page }) => {
    const phone = await isPhone(page);
    await openRoute(page, '/orders', /orders/i);
    // The first paint is server-rendered with the phone layout; the media query
    // settles after hydration, so poll instead of reading the initial DOM.
    await expect
      .poll(
        async () =>
          page.locator('article[data-order-list-card-ui]').evaluateAll((cards) =>
            Array.from(new Set(cards.map((card) => card.getAttribute('data-order-list-card-ui')))),
          ),
        { timeout: 10_000 },
      )
      .toEqual([phone ? 'mobile' : 'desktop']);
    // The wide layout is a two-column (tablet) or four-column (xl) grid; the
    // phone layout stacks sections with dividers instead.
    const main = page.locator('[data-order-card-main]').first();
    if (phone) {
      await expect(main).toHaveClass(/divide-y/);
    } else {
      await expect(main).toHaveClass(/grid-cols-2/);
    }
  });

  test('order detail exposes its sections as tabs on every viewport', async ({ page }) => {
    // The phone layout uses a horizontally scrollable tab strip (a picker that
    // hid the tabs was removed deliberately — see order-detail-tabs-shell.tsx),
    // so the tablist must be visible on phones too and the strip must scroll
    // inside its own container instead of dragging the page sideways.
    await page.goto(`/orders/${orderId}`);
    const tabs = page.getByRole('tablist');
    await expect(tabs.first()).toBeVisible();
    const stripScrolls = await tabs.first().evaluate((el) => {
      const container = el.parentElement;
      return !!container && container.classList.contains('overflow-x-auto');
    });
    expect(stripScrolls, 'tab strip scrolls inside its own container').toBe(true);
  });

  test('wide tables live inside their own scroll container', async ({ page }) => {
    // A table wider than the page is acceptable — but only if it scrolls inside
    // a container, otherwise it drags the whole page sideways on iOS.
    for (const [path, heading] of [
      ['/inventory', /inventory/i],
      ['/customers', /customers/i],
    ] as const) {
      await openRoute(page, path, heading);
      const unsheltered = await page.evaluate(() =>
        Array.from(document.querySelectorAll('main table'))
          .filter((table) => {
            const style = getComputedStyle(table);
            if (style.display === 'none') return false;
            let node = table.parentElement;
            while (node) {
              const parentStyle = getComputedStyle(node);
              if (['auto', 'scroll'].includes(parentStyle.overflowX)) return false;
              node = node.parentElement;
            }
            return true;
          })
          .map((table) => table.className.toString().slice(0, 40)),
      );
      expect(unsheltered, `${path} has a table outside a scroller`).toEqual([]);
    }
  });
});
