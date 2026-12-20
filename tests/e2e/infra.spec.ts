import { expect, test } from '@playwright/test';
import { callAction } from './helpers/actions';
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
  const res = await callAction(page.request, 'createOrderAction', [{}]);
  // Denial is what matters. Current shape: requireUser()'s NEXT_REDIRECT is
  // swallowed by guardedAction's catch and surfaces as code INTERNAL
  // (recorded as a policy finding — see docs/e2e/policy-mismatch-report).
  expect(res.ok, JSON.stringify(res)).toBe(false);
  expect(['INTERNAL', 'UNAUTHENTICATED', 'UNAUTHENTICATED_OR_REDIRECT', 'FORBIDDEN'], JSON.stringify(res)).toContain(res.code);
});
