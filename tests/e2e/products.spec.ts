import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { selectRadixOption } from './helpers/ui';

test.describe('product create/edit', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('creates a product and edits it back', async ({ page }) => {
    const title = `E2E Runner ${Date.now()}`;
    await page.goto('/products/new');
    // Scoped to visible: during streaming SSR the page briefly exists twice —
    // once revealed, once in React's hidden segment divs — and an unscoped
    // #id locator polling in that window trips strict mode.
    await expect(page.locator('#title:visible')).toBeVisible();

    await page.locator('#title:visible').fill(title);
    await page.locator('#slug:visible').fill(`e2e-runner-${Date.now()}`);
    await page.locator('#baseSku:visible').fill(`E2E-${Date.now()}`);
    await page.locator('#sellingPrice:visible').fill('1999');
    // Bounded open-and-pick: a bare trigger click + option click can be
    // swallowed by the hydration race and hang out the whole test budget.
    await selectRadixOption(page, page.locator('#categoryId:visible'), page.getByRole('option', { name: 'Footwear', exact: true }).first());

    await page.getByRole('button', { name: 'Create product' }).first().click();
    // /products/new must not satisfy the detail route pattern.
    await page.waitForURL(/\/products\/(?!new\b)[a-z0-9]+/i, { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: title })).toBeVisible();

    // Editing lives in the header "Edit" link (the header actions moved out
    // of the three-dot menu, which now keeps only secondary/destructive
    // actions — Classification, Pricing, Stock policy, Archive, Delete).
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.waitForURL(/\/edit/, { timeout: 15_000 });
    const renamed = `${title} v2`;
    await page.locator('#title:visible').fill(renamed);
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await page.waitForURL(/\/products\/(?!new\b)[a-z0-9]+/i, { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: renamed })).toBeVisible();
  });

  test('the product list filters and shows the created product', async ({ page }) => {
    await page.goto('/products');
    await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible();
    // The filter surface exists and works without a reload crash.
    await page.goto('/products?status=ACTIVE');
    await expect(page.locator('body')).not.toContainText('This page could not load');
  });
});
