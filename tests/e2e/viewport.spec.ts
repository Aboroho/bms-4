import { expect, test } from '@playwright/test';
import { overflowsHorizontally, signIn } from './helpers';

/**
 * Desktop and mobile projects both run this file: the mobile project is the
 * narrow-viewport no-clipping gate (iPhone 13), the desktop project proves the
 * same pages are stable at 1280px.
 */

const PAGES: Array<[path: string, marker: RegExp]> = [
  ['/overview', /overview/i],
  ['/orders', /orders/i],
  ['/products', /products/i],
  ['/inventory', /inventory/i],
  ['/purchases', /purchases/i],
  ['/courier-payment', /courier payment/i],
  ['/returns', /returns/i],
  ['/inventory/racks/ready-parcel', /ready parcel/i],
  ['/customers', /customers/i],
];

test.describe('shell pages', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  for (const [path, marker] of PAGES) {
    test(`${path} renders without an error boundary`, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBeLessThan(500);
      await expect(page.getByText(/This page could not load|The app hit an unexpected problem/)).toHaveCount(0);
      // Assert the page heading in main: bare getByText can match hidden
      // duplicates first (collapsed sidebar, hidden breadcrumbs on mobile).
      await expect(page.locator('main').getByRole('heading', { name: marker }).first()).toBeVisible();
    });
  }

  test('no page scrolls horizontally at this viewport', async ({ page }) => {
    for (const [path] of PAGES) {
      await page.goto(path);
      // Tables may scroll inside their own container; the DOCUMENT must not.
      const overflows = await overflowsHorizontally(page);
      expect(overflows, `${path} overflows horizontally at ${page.viewportSize()?.width}px`).toBe(false);
    }
  });
});
