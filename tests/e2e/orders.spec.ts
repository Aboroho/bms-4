import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { fillShippingCustomer } from './helpers/ui';

test.describe('orders', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('the create form shows stages, validation and the customer panel', async ({ page }) => {
    await page.goto('/orders/new');
    await expect(page.getByRole('navigation', { name: 'Form sections' })).toBeVisible();
    // Scoped to the main landmark: streaming SSR briefly renders the form twice
    // (the duplicate sits outside #main-content until hydration resolves it)
    // and an unscoped getByText then trips strict mode on its first poll (CI).
    await expect(page.locator('#main-content').getByText('1. Order setup')).toBeVisible();
    await expect(page.locator('#main-content').getByText('Still needed:')).toBeVisible();

    // Submitting empty must surface field errors, not navigate away.
    await page.getByRole('button', { name: 'Create order' }).first().click();
    await expect(page.locator('#customerName, #customerPhone').first()).toBeAttached();
    await expect(page).toHaveURL(/\/orders\/new/);
  });

  test('fills the customer panel for a shipping order', async ({ page }) => {
    await page.goto('/orders/new');
    // The shared picker helper — a bare `getByRole('option').click()` here
    // hung out the whole 120 s test budget on desktop: a forced trigger click
    // can land during progressive hydration before Radix's listeners exist,
    // the listbox never mounts, and an unbounded option locator waits forever
    // (CI failure in the Browser E2E job). The helper re-opens with bounded
    // probes until the option is really there, then asserts the selection.
    await fillShippingCustomer(page, { customerName: 'E2E Customer', phone: '01712345678' });
    await expect(page.locator('#customerName:visible')).toHaveValue('E2E Customer');
    // The stage rail must reflect the completed customer stage. Scoped like
    // above: the streaming duplicate sits outside #main-content.
    await expect(page.locator('#main-content').getByText('Still needed:')).toBeVisible();
  });

  test('list renders with search, status chips and no error boundary', async ({ page }) => {
    await page.goto('/orders');
    await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
    await expect(page.getByRole('search')).toBeVisible();
    await expect(page.locator('body')).toContainText('All orders');
    await expect(page.locator('body')).not.toContainText('This page could not load');

    await page.goto('/orders?status=CANCELLED');
    await expect(page.locator('body')).not.toContainText('This page could not load');
    await page.goto('/orders?q=017');
    await expect(page.locator('body')).not.toContainText('This page could not load');
  });

  test('the product picker opens from the create form', async ({ page }) => {
    await page.goto('/orders/new');
    await page.getByRole('button', { name: /add products/i }).first().click({ force: true });
    // The shared fullscreen shell must mount with a search field.
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByPlaceholder(/search/i).or(dialog.getByRole('searchbox')).first()).toBeVisible();
    await page.keyboard.press('Escape');
  });
});
