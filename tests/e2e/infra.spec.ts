import { expect, test } from '@playwright/test';
import { actionId, callAction } from './helpers/actions';
import { expectInventoryBalance, expectInventoryLedgerReconciled, expectNoNegativeBalances } from './helpers/assertions';
import { closeDb, one, seedStoresDb } from './helpers/db';
import { ensureRegularProduct, grantOpeningStock } from './helpers/fixtures';
import { ordersViewer, seededIdentity, signIn } from './helpers/auth';

/**
 * Stage 2 infrastructure proof: the three assertion dimensions must work
 * before any business test is written —
 *   1. read-only DB oracle,
 *   2. fixture setup (setup-only writes),
 *   3. backend action probing with a real session (UI bypass).
 */

test.afterAll(async () => {
  await closeDb();
});

test('db oracle reads seeded stores read-only @infra', async () => {
  const stores = await seedStoresDb();
  expect(stores.length).toBeGreaterThanOrEqual(3);
  const main = stores.find((s) => s.code === 'MAIN');
  expect(main).toBeTruthy();
});

test('fixture opening stock satisfies balances and the rack invariant @infra', async () => {
  const stores = await seedStoresDb();
  const main = stores.find((s) => s.code === 'MAIN')!;
  const product = await ensureRegularProduct();
  await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 12, unitCost: 700, title: product.title, sku: product.sku });

  await expectInventoryBalance({ stockItemId: product.stockItemId, bucket: 'AVAILABLE', storeId: main.id, expected: 12 });
  await expectInventoryBalance({ stockItemId: product.stockItemId, bucket: 'BOOKED', storeId: main.id, expected: 0 });
  await expectInventoryLedgerReconciled({ stockItemId: product.stockItemId, storeId: main.id });
  await expectNoNegativeBalances();

  // The fixture document itself is a typed, referenced ledger row.
  const mov = await one<{ n: string }>(
    `SELECT COUNT(*) AS n FROM "InventoryMovement"
      WHERE "stockItemId" = $1 AND "referenceType" = 'PURCHASE' AND "purchaseLineId" IS NOT NULL`,
    [product.stockItemId],
  );
  expect(Number(mov?.n)).toBe(1);
});

test('backend action probing distinguishes permission from validation @infra @permissions', async ({ page }) => {
  // Admin: permission passes → the schema layer rejects the empty payload.
  await signIn(page, await seededIdentity('admin'));
  const asAdmin = await callAction(page.request, 'createOrderAction', [{}]);
  expect(asAdmin.ok, `admin probe should reach validation, got ${JSON.stringify(asAdmin)}`).toBe(false);
  expect(asAdmin.code, JSON.stringify(asAdmin)).toBe('VALIDATION');

  // Restricted viewer: permission is checked BEFORE validation → FORBIDDEN,
  // proving the backend denies even when the UI is bypassed.
  await signIn(page, await seededIdentity('staff'));
  const viewer = await ordersViewer();
  await signIn(page, viewer);
  const asViewer = await callAction(page.request, 'createOrderAction', [{}]);
  expect(asViewer.ok).toBe(false);
  expect(asViewer.code, JSON.stringify(asViewer)).toBe('FORBIDDEN');
});

test('unauthenticated action call is rejected @infra @permissions', async ({ page }) => {
  const base = process.env.E2E_BASE ?? 'http://127.0.0.1:3100';
  const res = await page.request.post(`${base}/overview`, {
    headers: {
      'Next-Action': actionId('createOrderAction'),
      'Content-Type': 'text/plain;charset=UTF-8',
      Accept: 'text/x-component',
      Origin: base,
    },
    data: '[{}]',
    // Do not follow the redirect — assert the action's own response.
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  /*
   * requireUser() redirects a missing session to /login. The action guard
   * must propagate that redirect (303 + x-action-redirect) exactly like a
   * page load — swallowing it into a generic INTERNAL error was a recorded
   * policy finding, now fixed (docs/e2e/policy-mismatch-report.md).
   */
  expect(res.status(), 'action must redirect, not error').toBe(303);
  expect(res.headers()['x-action-redirect'] ?? '', 'redirect target must be /login').toContain('/login');
  const text = await res.text();
  expect(text, 'no INTERNAL collapse').not.toContain('"code":"INTERNAL"');
});
