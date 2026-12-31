import { expect, test } from '@playwright/test';
import { closeDb, one, query, seedStoresDb } from '../helpers/db';
import { ensureCustomer, ensureRegularProduct, grantOpeningStock } from '../helpers/fixtures';
import { seededIdentity, signIn } from '../helpers/auth';
import { createShippingOrder } from '../helpers/ui';
import {
  expectBalances,
  expectInventoryBalance,
  expectInventoryLedgerReconciled,
  expectMovement,
  expectMovementCount,
  expectNoInventoryMovement,
} from '../helpers/assertions';

/**
 * Order creation — UI behaviour, backend enforcement and business outcome
 * verified together (Stage 3). Every test builds its own product + opening
 * stock so balances are asserted against a known baseline.
 */

test.afterAll(async () => {
  await closeDb();
});

test('shipping order reserves stock and snapshots the whole document @orders', async ({ page }) => {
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
    deliveryCharge: '60',
    amountPaid: '500',
    lineDiscount: '100',
    orderDiscountValue: '50',
    orderDiscountType: 'FIXED',
    internalNote: 'e2e internal note',
    courierNote: 'e2e courier note',
  });

  // --- document shape -------------------------------------------------------
  const order = await one<{ status: string; storeid: string; customerphone: string; deliverycharge: string; discval: string; discamt: string }>(
    `SELECT status, "storeId" AS storeid, "customerPhone" AS customerphone,
            "deliveryCharge" AS deliverycharge,
            "orderDiscountValue" AS discval, "orderDiscountAmount" AS discamt
       FROM "Order" WHERE id = $1`,
    [orderId],
  );
  expect(order, 'order row').toBeTruthy();
  expect(order!.status).toBe('PENDING'); // Pending reserves stock (policy §8.1)
  expect(order!.storeid).toBe(main.id);
  expect(order!.customerphone).toBe(customer.phone);
  expect(Number(order!.deliverycharge)).toBe(60);
  expect(Number(order!.discval)).toBe(50); // user-entered FIXED discount
  expect(Number(order!.discamt)).toBe(50); // computed amount, never allocated to lines

  // Line: qty 2, unit price from fixture, FIXED line discount 100.
  const lines = await query<{ quantity: number; unitprice: string; linediscount: string; linetotal: string; status: string; stockitemid: string }>(
    `SELECT quantity, "unitPrice" AS unitprice, "lineDiscount" AS linediscount, "lineTotal" AS linetotal, status, "stockItemId" AS stockitemid
       FROM "OrderLine" WHERE "orderId" = $1`,
    [orderId],
  );
  expect(lines).toHaveLength(1);
  const line = lines[0];
  expect(line.quantity).toBe(2);
  expect(Number(line.unitprice)).toBe(1500);
  expect(Number(line.linediscount)).toBe(100); // 2×1500 − 100 = 2900
  expect(Number(line.linetotal)).toBe(2900);
  expect(line.status).toBe('PENDING');
  expect(line.stockitemid).toBe(product.stockItemId);

  // Customer snapshot must reference the customer record (existing-customer
  // selection via phone) — not a free-floating string.
  const snap = await one<{ customerid: string }>('SELECT "customerId" AS customerid FROM "Order" WHERE id = $1', [orderId]);
  expect(snap!.customerid).toBe(customer.id);

  // --- financial totals -----------------------------------------------------
  // collectable = lineTotals − orderDiscount + delivery = 2900 − 50 + 60 = 2910.
  // The advance is a money record, not a column on the order.
  const totals = await one<{ collectable: string; linediscounttotal: string }>(
    `SELECT oc.amount AS collectable, o."lineDiscountTotal" AS linediscounttotal
       FROM "Order" o JOIN "OrderCollectable" oc ON oc."orderId" = o.id
      WHERE o.id = $1`,
    [orderId],
  );
  expect(Number(totals!.collectable)).toBe(2910);
  const advance = await one<{ amount: string; source: string }>(
    'SELECT amount, source FROM "OrderCollection" WHERE "orderId" = $1',
    [orderId],
  );
  expect(Number(advance!.amount)).toBe(500);
  expect(advance!.source).toBe('MANUAL');
  expect(Number(totals!.linediscounttotal)).toBe(100); // line discount stays on lines

  // --- inventory outcome ----------------------------------------------------
  // Reservation: AVAILABLE → BOOKED (2) at MAIN; nothing else moves.
  await expectBalances([
    { stockItemId: product.stockItemId, bucket: 'AVAILABLE', storeId: main.id, expected: 8 },
    { stockItemId: product.stockItemId, bucket: 'BOOKED', storeId: main.id, expected: 2 },
    { stockItemId: product.stockItemId, bucket: 'OUTGOING_TRANSIT', storeId: main.id, expected: 0 },
  ]);
  await expectMovement({
    stockItemId: product.stockItemId,
    sourceBucket: 'AVAILABLE',
    destinationBucket: 'BOOKED',
    quantity: 2,
    sourceStoreId: main.id,
    destinationStoreId: main.id,
    referenceType: 'ORDER',
    referenceId: orderId,
    movementType: 'ORDER_STATUS',
  });
  await expectInventoryLedgerReconciled({ stockItemId: product.stockItemId, storeId: main.id });

  // --- audit ----------------------------------------------------------------
  const activity = await one<{ n: string }>(
    `SELECT COUNT(*) AS n FROM "ActivityLog" WHERE "entityId" = $1 AND action = 'ORDER_CREATED'`,
    [orderId],
  );
  expect(Number(activity!.n)).toBeGreaterThanOrEqual(1);
});

test('whole order goes Pre-order when a line lacks stock — no partial reservation @orders @policy', async ({ page }) => {
  const stores = await seedStoresDb();
  const main = stores.find((s) => s.code === 'MAIN')!;
  const product = await ensureRegularProduct({ price: 900 });
  await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 3, unitCost: 400, title: product.title, sku: product.sku });

  await signIn(page, await seededIdentity('admin'));
  // Request 5 of 3 available → policy: the ENTIRE order becomes Pre-order
  // and no partial basket reservation is made.
  const orderId = await createShippingOrder(page, {
    storeName: main.name,
    sku: product.sku,
    productTitle: product.title,
    quantity: 5,
    phone: `018${Date.now().toString().slice(-8)}`.slice(0, 11),
  });

  const status = await one<{ status: string }>('SELECT status FROM "Order" WHERE id = $1', [orderId]);
  expect(status!.status).toBe('PRE_ORDER');

  // No reservation: AVAILABLE untouched, no BOOKED row/movement.
  await expectBalances([
    { stockItemId: product.stockItemId, bucket: 'AVAILABLE', storeId: main.id, expected: 3 },
    { stockItemId: product.stockItemId, bucket: 'BOOKED', storeId: main.id, expected: 0 },
  ]);
  await expectNoInventoryMovement('ORDER', orderId);
  await expectInventoryLedgerReconciled({ stockItemId: product.stockItemId, storeId: main.id });
});

test('double-submitting the create form yields exactly one order @orders @idempotency', async ({ page }) => {
  // The mobile picker and the double submit are both slow on this viewport;
  // the budget is about waiting for the app, not about changing what is asserted.
  test.setTimeout(240_000);
  const stores = await seedStoresDb();
  const main = stores.find((s) => s.code === 'MAIN')!;
  const product = await ensureRegularProduct({ price: 1200 });
  await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 6, unitCost: 500, title: product.title, sku: product.sku });
  const phone = `019${Date.now().toString().slice(-8)}`.slice(0, 11);

  await signIn(page, await seededIdentity('admin'));
  await page.goto('/orders/new');
  const { selectStore, fillShippingCustomer, addProductViaPicker } = await import('../helpers/ui');
  await expect(page.getByRole('navigation', { name: 'Form sections' })).toBeVisible();
  await selectStore(page, main.name);
  await fillShippingCustomer(page, { phone });
  await addProductViaPicker(page, product.sku);
  // Bounded: if the picker added the wrong product (the mis-add the helper
  // warns about), the quantity label never renders — fail fast with the SKU
  // named instead of waiting out the whole test budget (CI: 240 s timeout).
  await page.getByLabel(`Quantity for ${product.sku}`).locator('visible=true').first().fill('1', { timeout: 15_000 });

  const submit = page.getByRole('button', { name: 'Create order' }).first();
  // Two clicks as fast as the browser will take them, without either one waiting
  // for the navigation it triggers: waiting here deadlocks the mobile layout,
  // where the fixed action bar detaches while the form submits. The second click
  // must still be a no-op (same idempotency key). The clicks stay BOUNDED: a
  // lingering Radix portal over the action bar fails actionability forever and
  // .catch would otherwise swallow the error but not the whole test budget
  // (CI: 240 s test timeout); a blocked click surfaces via the URL assert
  // below, which names the state it observed.
  await submit.click({ noWaitAfter: true, timeout: 10_000 }).catch(() => undefined);
  await submit.click({ noWaitAfter: true, timeout: 10_000 }).catch(() => undefined);
  try {
    /*
     * `toHaveURL` polls the address bar. `waitForURL(..., waitUntil: 'commit')`
     * only completes on a document navigation, and the create flow is a
     * same-document App Router transition: the URL could already be the new
     * order while the wait sat there until the test timed out.
     */
    await expect(page).toHaveURL(/\/orders\/(?!new)[a-z0-9]{15,}/i, { timeout: 120_000 });
  } catch (error) {
    const body = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
    throw new Error(`the form never navigated to the new order (url=${page.url()}, body=${body})`, { cause: error });
  }
  // Give any straggler request time to land, then count.
  await page.waitForTimeout(2_000);

  const orders = await query<{ id: string }>('SELECT id FROM "Order" WHERE "customerPhone" = $1', [phone]);
  expect(orders, `expected exactly one order for ${phone}, got ${orders.length}`).toHaveLength(1);

  // Reservation happened exactly once.
  await expectMovementCount({
    stockItemId: product.stockItemId,
    sourceBucket: 'AVAILABLE',
    destinationBucket: 'BOOKED',
    quantity: 1,
    referenceType: 'ORDER',
    referenceId: orders[0].id,
  }, 1);
  await expectInventoryBalance({ stockItemId: product.stockItemId, bucket: 'AVAILABLE', storeId: main.id, expected: 5 });
  await expectInventoryBalance({ stockItemId: product.stockItemId, bucket: 'BOOKED', storeId: main.id, expected: 1 });
});
