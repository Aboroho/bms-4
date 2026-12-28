import { expect, test, type Page } from '@playwright/test';
import { signIn, SEEDED_ADMIN } from './helpers/auth';
import { one } from './helpers/db';

/**
 * Browser Back handling for overlays (the shared overlay-history stack
 * wired into every ui Dialog/Sheet/Drawer root):
 *
 * - Back while an overlay is open closes ONLY that overlay; the page
 *   underneath stays put.
 * - A further Back after every overlay closed navigates normally.
 * - Nested overlays (Edit-items dialog → product picker inside it) close
 *   topmost-first.
 * - Ordinary dismissal (Escape, close buttons) leaves no stale history
 *   entry: the next Back navigates immediately.
 *
 * Runs in both projects: desktop exercises Radix Dialog presentations,
 * mobile additionally exercises the Vaul drawer presentation (the
 * /products filters bottom sheet) and the phone full-screen picker.
 */

async function openPickerOnNewOrder(page: Page) {
  await signIn(page, SEEDED_ADMIN);
  await page.goto('/orders/new');
  await page.getByRole('button', { name: /add products/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

test('Back closes the product picker overlay without navigating away', async ({ page }) => {
  await openPickerOnNewOrder(page);

  await page.goBack();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(page.url()).toContain('/orders/new');

  // All overlays closed: Back is ordinary navigation again.
  await page.goBack();
  await expect(page).not.toHaveURL(/\/orders\/new/);
});

test('Escape dismissal leaves no stale entry: the next Back navigates', async ({ page }) => {
  await openPickerOnNewOrder(page);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(page.url()).toContain('/orders/new');

  await page.goBack();
  await expect(page).not.toHaveURL(/\/orders\/new/);
});

test('nested overlays close topmost-first: picker, then editor, then navigate', async ({ page }) => {
  await signIn(page, SEEDED_ADMIN);
  const order = await one<{ id: string }>(
    `SELECT id FROM "Order" WHERE status = 'PENDING' ORDER BY "createdAt" ASC LIMIT 1`,
  );
  test.skip(!order, 'seed has no pending order to edit');
  await page.goto(`/orders/${order!.id}`);

  // Radix marks a covered dialog aria-hidden; includeHidden counts both layers.
  const dialogs = page.getByRole('dialog', { includeHidden: true });

  await page.getByRole('button', { name: /edit items/i }).click();
  await expect(dialogs).toHaveCount(1);

  // The picker opens as a second, nested overlay above the editor.
  await page.getByRole('button', { name: /add item/i }).click();
  await expect(dialogs).toHaveCount(2);
  expect(page.url()).toContain(`/orders/${order!.id}`);

  // First Back: picker closes; the editor underneath stays open.
  await page.goBack();
  await expect(dialogs).toHaveCount(1);
  expect(page.url()).toContain(`/orders/${order!.id}`);

  // Second Back: editor closes; still on the order page.
  await page.goBack();
  await expect(dialogs).toHaveCount(0);
  expect(page.url()).toContain(`/orders/${order!.id}`);

  // Third Back: ordinary navigation away from the order.
  await page.goBack();
  await expect(page).not.toHaveURL(new RegExp(`/orders/${order!.id}$`));
});

test('mobile bottom sheet (Vaul drawer) closes on Back without navigating', async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, 'bottom sheet is the mobile presentation');
  await signIn(page, SEEDED_ADMIN);
  await page.goto('/products');
  await page.getByRole('button', { name: /^Filters/ }).click();
  const sheet = page.locator('[data-draggable-bottom-sheet]');
  await expect(sheet).toBeVisible();

  await page.goBack();
  await expect(sheet).toBeHidden();
  expect(page.url()).toContain('/products');

  await page.goBack();
  await expect(page).not.toHaveURL(/\/products$/);
});
