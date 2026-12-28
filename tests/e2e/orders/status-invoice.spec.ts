import { test, expect } from '@playwright/test';
import { seededIdentity, signIn } from '../helpers/auth';
import { ensureRegularProduct, grantOpeningStock } from '../helpers/fixtures';
import { one, query, seedStoresDb } from '../helpers/db';
import { callAction } from '../helpers/actions';
import { createShippingOrder, changeOrderStatusViaUi } from '../helpers/ui';

test.describe('Order status and invoice document', () => {
  test.setTimeout(150_000);

  test('status transitions obey the allowed matrix in UI and backend', async ({ page }) => {
    const stores = await seedStoresDb();
    const main = stores.find((s) => s.code === 'MAIN')!;
    const product = await ensureRegularProduct({ price: 1200 });
    await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 10, unitCost: 700, title: product.title, sku: product.sku });

    await signIn(page, await seededIdentity('admin'));
    const orderId = await createShippingOrder(page, {
      storeName: main.name, sku: product.sku, productTitle: product.title, quantity: 1,
      phone: `017${Date.now().toString().slice(-8)}`.slice(0, 11), customerName: 'E2E Status Buyer',
    });

    // --- Backend enforcement on a PENDING order -----------------------------
    // Matrix-forbidden (in schema enum, not allowed from PENDING).
    const dispatched = await callAction(page.request, 'changeOrderStatusAction', [{ orderId, status: 'DISPATCHED' }]);
    expect(dispatched.ok, `PENDING→DISPATCHED must be refused: ${JSON.stringify(dispatched)}`).toBe(false);

    // Derived status — not even in the schema enum.
    const delivered = await callAction(page.request, 'changeOrderStatusAction', [{ orderId, status: 'DELIVERED' }]);
    expect(delivered.ok, `DELIVERED is a derived status and must be refused: ${JSON.stringify(delivered)}`).toBe(false);

    const movementsBefore = await one<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "InventoryMovement" WHERE "referenceType" = 'ORDER' AND "referenceId" = $1`, [orderId]);

    // --- UI allowed path ----------------------------------------------------
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByRole('button', { name: /change status/i })).toBeVisible();

    // The menu must not offer derived/forbidden targets.
    await page.getByRole('button', { name: /change status/i }).first().click();
    await expect(page.getByRole('menuitem', { name: 'Delivered' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Dispatched' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await changeOrderStatusViaUi(page, 'Confirmed');
    let order: { status: string; version?: number } | null = await one<{ status: string; version: number }>(
      'SELECT status, version FROM "Order" WHERE id = $1', [orderId]);
    expect(order?.status).toBe('CONFIRMED');
    // Status moves stay outside the edit-version protocol (intentional:
    // document-edit revision only).
    expect(order?.version, 'status change must not bump the edit version').toBe(1);
    // Pending → Confirmed posts no movement: units were booked at creation.
    const afterConfirm = await one<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "InventoryMovement" WHERE "referenceType" = 'ORDER' AND "referenceId" = $1`, [orderId]);
    expect(afterConfirm?.n).toBe(movementsBefore?.n);
    await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();

    // RTD-from-booking-only: the backend refuses Ready-to-dispatch as a
    // direct target even with an override.
    const forceRtd = await callAction(page.request, 'changeOrderStatusAction', [
      { orderId, status: 'READY_TO_DISPATCH', override: true, reason: 'E2E forced attempt' },
    ]);
    expect(forceRtd.ok, `READY_TO_DISPATCH must be refused as a direct target: ${JSON.stringify(forceRtd)}`).toBe(false);
    // The menu mirrors the backend: from Confirmed there are no override
    // items at all (RTD comes only from booking; derived targets such as
    // Delivered/Lost/PD/PX have dedicated workflows). Regression for the
    // "always-failing Force menu items" fix.
    await page.getByRole('button', { name: /change status/i }).first().click();
    await expect(page.getByRole('menuitem', { name: /^force/i })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Ready to dispatch' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // On hold releases the reservation: Booked → Available posts a movement.
    await changeOrderStatusViaUi(page, 'On hold');
    order = await one<{ status: string }>('SELECT status FROM "Order" WHERE id = $1', [orderId]);
    expect(order?.status).toBe('ON_HOLD');
    const afterHold = await one<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "InventoryMovement" WHERE "referenceType" = 'ORDER' AND "referenceId" = $1`, [orderId]);
    expect(Number(afterHold?.n), 'releasing the hold must post a release movement').toBeGreaterThan(Number(movementsBefore?.n));

    // Re-confirming re-reserves the units.
    await changeOrderStatusViaUi(page, 'Confirmed');
    order = await one<{ status: string }>('SELECT status FROM "Order" WHERE id = $1', [orderId]);
    expect(order?.status).toBe('CONFIRMED');
    const afterReconfirm = await one<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "InventoryMovement" WHERE "referenceType" = 'ORDER' AND "referenceId" = $1`, [orderId]);
    expect(Number(afterReconfirm?.n), 're-confirming must post a re-reserve movement').toBeGreaterThan(Number(afterHold?.n));

    // Status history recorded the journey.
    const history = await query<{ status: string }>(
      `SELECT DISTINCT "toStatus" AS status FROM "OrderStatusHistory" WHERE "orderId" = $1`, [orderId]);
    const statuses = history.map((h) => h.status);
    expect(statuses).toContain('CONFIRMED');
    expect(statuses).toContain('ON_HOLD');
  });


  test('invoice print document renders the persisted document fields', async ({ page }) => {
    const stores = await seedStoresDb();
    const main = stores.find((s) => s.code === 'MAIN')!;
    const product = await ensureRegularProduct({ price: 1500 });
    await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 8, unitCost: 700, title: product.title, sku: product.sku });

    await signIn(page, await seededIdentity('admin'));
    const orderId = await createShippingOrder(page, {
      storeName: main.name, sku: product.sku, productTitle: product.title, quantity: 2,
      phone: `019${Date.now().toString().slice(-8)}`.slice(0, 11), customerName: 'E2E Invoice Buyer',
      deliveryCharge: '40',
    });

    const order = await one<{ code: string; collectable: string; deliverycharge: string; customerphone: string }>(
      `SELECT o.code, oc.amount AS collectable, o."deliveryCharge" AS deliverycharge, o."customerPhone" AS customerphone
         FROM "Order" o JOIN "OrderCollectable" oc ON oc."orderId" = o.id
        WHERE o.id = $1`, [orderId]);

    // The print route serves the real invoice document (HTML print view — the
    // app has no PDF engine; print-to-PDF happens in the browser).
    const response = await page.goto(`/print/orders/${orderId}/invoice?format=normal`);
    expect(response?.status()).toBe(200);
    await expect(page.getByText(/invoice\s*#/i)).toBeVisible();
    await expect(page.getByText(order!.code).first()).toBeVisible();
    await expect(page.getByText(main.name)).toBeVisible();
    await expect(page.getByText(order!.customerphone!)).toBeVisible();
    await expect(page.getByText(product.sku)).toBeVisible();
    // Priced document: 2 × ৳1,500 + ৳40 delivery = ৳3,040 payable.
    // (The invoice document formats amounts in whole takas.)
    await expect(page.getByText('3,040').first()).toBeVisible();
    await expect(page.getByText('৳40').first()).toBeVisible();
  });
});
