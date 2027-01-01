import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import { closeDb, execSetup, one, seedStoresDb } from '../helpers/db';
import { ensureCustomer, ensureRegularProduct, ensureRole, ensureUser, grantOpeningStock, type RoleFixture } from '../helpers/fixtures';
import { seededIdentity, signIn } from '../helpers/auth';
import { createShippingOrder } from '../helpers/ui';

/**
 * Exchange initiation hand-off — the FULL flow in a real browser (spec 10.1/10.2).
 *
 * Clicking Next in the exchange selection dialog must land the user on the
 * actual replacement order creation form at /orders/new with the exchange
 * context: correct original order, selected lines and quantities, and the form
 * prefilled with the original customer, channel and store — for the Super
 * Administrator, for a regular user whose store-scope grants the permissions,
 * and from a globally selected store that differs from the original order's
 * store. Invalid or stale selections must produce an understandable
 * exchange-specific error state, never a silent no-op or a bare 404.
 */

test.afterAll(async () => {
  await closeDb();
});

/** Creates a delivered single-line order as the admin and returns its ids. */
async function deliveredOrder(page: Page): Promise<{ orderId: string; lineId: string; sku: string; code: string; customerName: string; customerPhone: string; storeName: string }> {
  const stores = await seedStoresDb();
  const main = stores.find((s) => s.code === 'MAIN')!;
  const product = await ensureRegularProduct({ price: 1500 });
  await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 10, unitCost: 700, title: product.title, sku: product.sku });
  const customer = await ensureCustomer({ phone: `017${Date.now().toString().slice(-8)}`.slice(0, 11) });
  await signIn(page, await seededIdentity('admin'));
  const orderId = await createShippingOrder(page, {
    storeName: main.name,
    sku: product.sku,
    productTitle: product.title,
    quantity: 2,
    phone: customer.phone,
    customerName: customer.name,
  });
  // Exchange eligibility reads the LINE status, which normally derives through
  // courier delivery; fixture-setup marks the single line (and the header)
  // delivered directly.
  await execSetup(`UPDATE "OrderLine" SET status = 'DELIVERED' WHERE "orderId" = $1`, [orderId]);
  await execSetup(`UPDATE "Order" SET status = 'DELIVERED' WHERE id = $1`, [orderId]);
  const order = await one<{ code: string }>(`SELECT code FROM "Order" WHERE id = $1`, [orderId]);
  const line = await one<{ id: string }>(`SELECT id FROM "OrderLine" WHERE "orderId" = $1`, [orderId]);
  return { orderId, lineId: line!.id, sku: product.sku, code: order!.code, customerName: customer.name, customerPhone: customer.phone, storeName: main.name };
}

async function openExchangeDialogAndSubmit(page: Page, sku: string, quantity = '1'): Promise<void> {
  await page.getByRole('tab', { name: 'Exchange', exact: true }).click();
  await expect(page.getByText('Create replacement order')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Select quantities' }).click();
  const dialog = page.locator('[data-slot="dialog-content"], [data-draggable-bottom-sheet]');
  await expect(dialog).toBeVisible();
  await page.getByLabel(`Exchange ${sku}`).check();
  if (quantity !== '1') {
    await page.getByLabel(`Exchange quantity of ${sku}`).fill(quantity);
  }
  await page.getByRole('button', { name: /Next/ }).click();
}

async function expectReplacementForm(page: Page, context: { code: string; sku: string; customerName: string; customerPhone: string; storeName: string }): Promise<void> {
  await expect(page).toHaveURL(new RegExp('/orders/new\\?exchange='));
  /*
   * Everything visible is asserted inside #main-content: during streaming SSR
   * React parks the completed page in a hidden document-level div before the
   * hydration swap moves it into place, so unscoped locators can transiently
   * resolve two copies of the same screen (observed in the traces).
   */
  const main = page.locator('#main-content');
  // The page IS the replacement order form: header, exchange summary card,
  // and the form prefilled from the original order.
  await expect(main.getByRole('heading', { name: `Exchange for ${context.code}` })).toBeVisible({ timeout: 20_000 });
  const summary = main.locator('[data-slot="card"]').filter({ hasText: 'Items being exchanged' });
  await expect(summary).toBeVisible();
  await expect(summary).toContainText(context.sku);
  await expect(summary).toContainText('×1');
  // The store field is prefilled with the original order's store. Assert the
  // combobox itself — the label text is "Store *", so getByLabel cannot be
  // exact, and unexact matching also hits the topbar's "Active store" switcher.
  await expect(main.locator('#storeId')).toHaveText(context.storeName);
  await expect(main.locator('#customerName')).toHaveValue(context.customerName);
  await expect(main.locator('#customerPhone')).toHaveValue(context.customerPhone);
  // Replacement items are selected on the normal order form: the Items card
  // is present with its picker and no product rows yet.
  // `has` locators are re-rooted to the matched card, so this one must be
  // page-scoped (not `main.getByText`, which would demand a nested #main-content).
  const itemsCard = page.locator('[data-slot="card"]').filter({ has: page.getByText('Items', { exact: true }) });
  await expect(itemsCard).toBeVisible();
  await expect(itemsCard.getByRole('button', { name: 'Add products' })).toBeVisible();
}

test.describe('exchange hand-off (desktop 1280×900)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('super admin: Next lands on the replacement order form with the exchange context', async ({ page }) => {
    const context = await deliveredOrder(page);
    await page.goto(`/orders/${context.orderId}`);
    await openExchangeDialogAndSubmit(page, context.sku);
    await expectReplacementForm(page, context);
    // Picked quantities are read-only in the summary; the URL carries them.
    expect(page.url()).toContain(`selections=${context.lineId}%3A1`);
  });

  test('super admin: flow works when the globally selected store differs from the original order store', async ({ page }) => {
    const context = await deliveredOrder(page);
    // Switch the global store header to the outlet before starting.
    await page.getByLabel('Active store').click();
    await page.getByRole('option', { name: 'Banani Outlet' }).click();
    await expect(page.getByLabel('Active store')).toContainText('Banani Outlet');
    await page.goto(`/orders/${context.orderId}`);
    await openExchangeDialogAndSubmit(page, context.sku);
    // The replacement form is initialized with the ORIGINAL order's store.
    await expectReplacementForm(page, context);
  });

  test('regular user with the required store permissions completes the same flow', async ({ page }) => {
    const stores = await seedStoresDb();
    const main = stores.find((s) => s.code === 'MAIN')!;
    const role: RoleFixture = await ensureRole('E2E Exchange Desk', ['orders.view', 'orders.create', 'exchanges.view', 'exchanges.create', 'products.lookup', 'customers.lookup']);
    const user = await ensureUser({ name: 'Exchange Desk E2E', role, stores: [main.id] });
    const context = await deliveredOrder(page);
    await signIn(page, { identifier: user.email, password: user.password });
    await page.goto(`/orders/${context.orderId}`);
    await openExchangeDialogAndSubmit(page, context.sku);
    await expectReplacementForm(page, context);
  });

  test('stale or invalid selections produce an exchange-specific error with a way back', async ({ page }) => {
    const context = await deliveredOrder(page);
    await page.goto(`/orders/new?exchange=${context.orderId}&selections=${'nonexistent-line'}%3A1`);
    const main = page.locator('#main-content');
    await expect(main.getByText('This exchange selection is no longer valid')).toBeVisible({ timeout: 20_000 });
    await expect(main.getByText('no longer eligible')).toBeVisible();
    await expect(main.getByRole('link', { name: 'Back to the original order' })).toBeVisible();
    // Not a bare 404.
    await expect(main.getByText('404')).toHaveCount(0);
  });

  test('an exchange link without selections explains what is missing', async ({ page }) => {
    const context = await deliveredOrder(page);
    await page.goto(`/orders/new?exchange=${context.orderId}`);
    const main = page.locator('#main-content');
    await expect(main.getByText('This exchange selection is no longer valid')).toBeVisible({ timeout: 20_000 });
    await expect(main.getByText('does not carry the picked items')).toBeVisible();
    await expect(main.getByRole('link', { name: 'Back to the original order' })).toBeVisible();
  });

  test('a nonexistent original order is a 404', async ({ page }) => {
    await signIn(page, await seededIdentity('admin'));
    await page.goto(`/orders/new?exchange=${randomUUID()}&selections=${'nonexistent-line'}%3A1`);
    await expect(page).toHaveURL(/\/orders\/new/);
    await expect(page.getByText('This page could not be found').or(page.getByText('404'))).toBeVisible({ timeout: 20_000 });
  });

  test('a user without exchange permissions is denied safely on the destination too', async ({ page }) => {
    const stores = await seedStoresDb();
    const main = stores.find((s) => s.code === 'MAIN')!;
    // A realistic order-creating colleague: orders.create carries catalogue
    // prerequisites (global products.lookup + customers.lookup and same-store
    // inventory.stock.view) that must be granted, or the user cannot create
    // orders anywhere and the generic no-store screen applies instead of the
    // exchange gate. No exchanges.* — that is the point of this test.
    const role = await ensureRole('E2E Plain Order Staff', [
      'orders.view',
      'orders.create',
      'inventory.stock.view',
      'products.lookup',
      'customers.lookup',
    ]);
    const user = await ensureUser({ name: 'Plain Staff E2E', role, stores: [main.id] });
    const context = await deliveredOrder(page);
    await signIn(page, { identifier: user.email, password: user.password });
    // The dialog entry point is not even offered without exchange permissions.
    await page.goto(`/orders/${context.orderId}`);
    await expect(page.getByRole('tab', { name: 'Exchange', exact: true })).toHaveCount(0);
    // The URL remains safely guarded server-side: no original-order data leaks.
    await page.goto(`/orders/new?exchange=${context.orderId}&selections=${context.lineId}%3A1`);
    const content = page.locator('#main-content');
    await expect(content.getByText('Exchange not available')).toBeVisible({ timeout: 20_000 });
    await expect(content.getByText('View exchanges and Create exchanges permissions')).toBeVisible();
  });
});

test.describe('exchange hand-off (mobile 390×844)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test('the bottom-sheet dialog footer submits the same navigation', async ({ page }) => {
    const context = await deliveredOrder(page);
    await page.goto(`/orders/${context.orderId}`);
    await openExchangeDialogAndSubmit(page, context.sku);
    await expectReplacementForm(page, context);
    // No horizontal page overflow on the destination either.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  });
});
