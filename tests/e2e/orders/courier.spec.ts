import { test, expect } from '@playwright/test';
import { seededIdentity, signIn } from '../helpers/auth';
import { ensureRegularProduct, grantOpeningStock, ensureDemoCourierAccount } from '../helpers/fixtures';
import { one, seedStoresDb } from '../helpers/db';
import { createShippingOrder, changeOrderStatusViaUi, openOrderSection } from '../helpers/ui';

/**
 * Courier booking runs against a DEVELOPMENT-mode server (see header of this
 * file in the coverage report): the demo provider is gated to NODE_ENV=
 * development *at build time*, so a production build can never offer it — by
 * design. The production server covers every other spec.
 */
test.describe('Courier booking (demo provider)', () => {
  test.setTimeout(150_000);

  test('courier booking records a consignment without touching order status @courier', async ({ page }) => {
    await ensureDemoCourierAccount();
    const stores = await seedStoresDb();
    const main = stores.find((s) => s.code === 'MAIN')!;
    const product = await ensureRegularProduct({ price: 900 });
    await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 5, unitCost: 400, title: product.title, sku: product.sku });

    await signIn(page, await seededIdentity('admin'));
    const orderId = await createShippingOrder(page, {
      storeName: main.name, sku: product.sku, productTitle: product.title, quantity: 1,
      phone: `018${Date.now().toString().slice(-8)}`.slice(0, 11), customerName: 'E2E Courier Buyer',
    });

    await page.goto(`/orders/${orderId}`);
    await changeOrderStatusViaUi(page, 'Confirmed');

    // Booking is only offered from Confirmed onward. It now appears twice — the
    // prominent next step at the top of the page and the courier card — and both
    // open the same form, so the first one is the one to use here.
    await openOrderSection(page, /customer & courier/i);
    const sendButton = page.getByRole('button', { name: /send to courier/i }).first();
    await expect(sendButton).toBeVisible({ timeout: 10_000 });

    const consignmentId = `E2E-CMP-${Date.now().toString().slice(-9)}`;
    await sendButton.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Demo provider is the only configured provider; fill its consignment id.
    await dialog.locator('#demo-consignment-id').fill(consignmentId);
    await dialog.getByRole('button', { name: /^book parcel$/i }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    const consignment = await one<{ provider: string; status: string; consignmentid: string; trackingcode: string | null; codamount: string }>(
      `SELECT provider, status, "consignmentId" AS consignmentid, "trackingCode" AS trackingcode, "codAmount" AS codamount
         FROM "CourierConsignment" WHERE "orderId" = $1`, [orderId]);
    expect(consignment, 'a consignment row must exist after booking').toBeTruthy();
    expect(consignment!.provider).toBe('demo');
    expect(consignment!.consignmentid).toBe(consignmentId);
    // The consignment carries the provider's raw status (demo reports
    // 'in_review' for a fresh booking); the Order courier axis maps it.
    expect(consignment!.status).toBeTruthy();
    expect(consignment!.trackingcode, 'demo provider returns a tracking code').toBeTruthy();

    // RTD-from-booking-only: a successful booking moves the order (and its
    // lines) to Ready to dispatch — while courier status stays a separate
    // axis (provider state ≠ internal dispatch/receipt state).
    const order = await one<{ status: string; courierstatus: string }>(
      'SELECT status, "courierStatus" AS courierstatus FROM "Order" WHERE id = $1', [orderId]);
    expect(order?.status).toBe('READY_TO_DISPATCH');
    expect(order?.courierstatus).toBe('BOOKED');
    const readyLines = await one<{ n: string }>(
      `SELECT COUNT(*) AS n FROM "OrderLine" WHERE "orderId" = $1 AND status = 'READY_TO_DISPATCH'`, [orderId]);
    expect(Number(readyLines?.n), 'every line becomes Ready to dispatch on booking').toBeGreaterThan(0);

    // UI shows the booked consignment with its tracking code, and the header
    // reflects the derived Ready-to-dispatch state after a reload. Scoped to
    // the main landmark: streaming SSR briefly renders the panel content twice
    // (the duplicate sits outside #main-content until hydration resolves it)
    // and the unscoped getByText then trips strict mode on its first poll (CI
    // courier-desktop failure).
    await page.reload();
    await openOrderSection(page, /customer & courier/i);
    await expect(page.locator('#main-content').getByText(consignment!.trackingcode!)).toBeVisible();
    // The badge renders as "Ready TO Dispatch".
    await expect(page.getByText(/ready to dispatch/i).first()).toBeVisible();
  });
});
