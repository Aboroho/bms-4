import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/*
 * Source contracts for the staff cart, its order integration and the
 * customer-prefilled order creation.
 *
 * These pin the invariants that cannot be exercised without a Next runtime:
 * permission guards, server-authoritative validation, the exact point where
 * cart quantities are consumed, and the promise that no customer PII ever
 * travels in a URL.
 */
const read = (path: string) => readFileSync(path, 'utf8');

describe('staff cart contracts', () => {
  it('is frontend-only: no Prisma, schema or server persistence in the cart feature', () => {
    for (const file of [
      'src/features/cart/shared.ts',
      'src/features/cart/ui/cart-provider.tsx',
      'src/features/cart/ui/components/cart-drawer.tsx',
    ]) {
      const source = read(file);
      expect(source).not.toContain('@/lib/prisma');
      expect(source).not.toContain('prisma.');
      expect(source).not.toContain("'use server'");
      expect(source).not.toContain('db.');
    }
    // Persistence is versioned, user-scoped localStorage only.
    const shared = read('src/features/cart/shared.ts');
    expect(shared).toContain('bms-staff-cart-v${CART_STORAGE_VERSION}:${userId}');
    // Snapshots are display-only and the docs say stored figures are never trusted.
    expect(shared).toMatch(/never trusted/i);
  });

  it('is gated on having at least one eligible order store and never bound to the selected store', () => {
    const layout = read('src/app/(dashboard)/layout.tsx');
    expect(layout).toContain('cartEnabled={scopes.orderStoreIds.length > 0}');
    const shell = read('src/components/layout/app-shell.tsx');
    expect(shell).toContain('<CartProvider userId={user.id} enabled={cartEnabled}>');
    // The provider reads no store selection whatsoever.
    const provider = read('src/features/cart/ui/cart-provider.tsx');
    expect(provider).not.toContain('activeStore');
    expect(provider).not.toContain('storeId');
    // Both entry points exist: bottom navigation (mobile) and top bar (desktop).
    expect(shell).toContain('<CartBottomNavTrigger />');
    expect(read('src/components/layout/topbar.tsx')).toContain('<CartTopbarTrigger />');
    expect(read('src/features/cart/ui/components/cart-drawer.tsx')).toContain('md:inline-flex');
  });

  it('checkout goes to /orders/new?fromCart=1 and never clears the cart on navigation', () => {
    const drawer = read('src/features/cart/ui/components/cart-drawer.tsx');
    expect(drawer).toContain("router.push('/orders/new?fromCart=1')");
    // The only consume path in the whole cart feature is the order-success one.
    expect(drawer).not.toContain('consume(');
    expect(read('src/features/cart/ui/cart-provider.tsx')).toContain('consumeCartQuantities');
  });
});

describe('cart order-integration contracts', () => {
  it('hydrates the whole cart in ONE batched, read-only, permission-guarded server action', () => {
    const actions = read('src/features/orders/server/picker.actions.ts');
    expect(actions).toContain('export async function hydrateOrderCartItemsAction');
    expect(actions).toContain("requireAggregatePermission('orders.create')");
    expect(actions).toContain("requireAggregatePermission('products.view')");
    // The store the form selected is validated against the caller's order
    // stores before any availability is reported (ForbiddenError otherwise).
    expect(actions).toContain('pickerStockScopes(user, okIds, storeId)');
    const query = read('src/features/orders/application/queries/picker.ts');
    // One findMany for the stock items, one for the products — never a query per cart item.
    expect(query).toContain('export async function hydrateOrderCartItems');
    expect(query).toContain("id: { in: ids }");
    expect(query).not.toMatch(/for \(const .*stockItemId[\s\S]{0,200}await prisma/);
  });

  it('consumes cart quantities ONLY after a successful create/exchange, never on failure or import', () => {
    const submission = read('src/features/orders/ui/hooks/use-order-submission.ts');
    // The consume callback fires inside the result.ok branch, after the edit
    // early-return — so edits, failed saves and thrown actions never consume.
    const okBranch = submission.indexOf('if (result.ok) {');
    const editReturn = submission.indexOf('if (initial) {', okBranch);
    const consume = submission.indexOf('onOrderCreated?.(', okBranch);
    expect(okBranch).toBeGreaterThan(-1);
    expect(editReturn).toBeGreaterThan(okBranch);
    expect(consume).toBeGreaterThan(editReturn);
    // And the failure branch (result.ok false → error banner) is separate.
    expect(submission).toContain('setServerError(result.error)');
    // The import path itself never consumes: importing only feeds line state.
    const lineSelection = read('src/features/orders/ui/hooks/use-order-line-selection.ts');
    const importFn = lineSelection.slice(lineSelection.indexOf('const importCartLines'));
    expect(importFn).not.toContain('consume');
    const parent = read('src/features/orders/ui/hooks/use-order-form.ts');
    expect(parent).toContain('onOrderCreated: (ordered) => cart.consume(ordered)');
  });

  it('keeps order creation store-scoped and stock validation server-authoritative', () => {
    const page = read('src/app/(dashboard)/orders/new/page.tsx');
    // The new-order form still only offers the user's orderStoreIds stores.
    expect(page).toContain('scopes.orderStoreIds.includes(store.id)');
    const importMerge = read('src/features/orders/ui/forms/cart-import.ts');
    // Import mirrors (never replaces) the in-store stock rule …
    expect(importMerge).toContain('OUT_OF_STOCK_IN_STORE');
    // … and the server remains the authority — the form re-checks stock on
    // every basket change through the picker scope action.
    expect(read('src/features/orders/ui/hooks/use-order-line-selection.ts')).toContain('orderPickerStockScopesAction');
  });
});

describe('customer-prefilled order creation contracts', () => {
  it('resolves the customer server-side from an opaque id and passes a separate customerPrefill prop', () => {
    const page = read('src/app/(dashboard)/orders/new/page.tsx');
    expect(page).toContain("const customerId = first('customerId');");
    expect(page).toContain('await getCustomer(customerId)');
    expect(page).toContain('customerPrefill={customerPrefill}');
    // Never the edit-mode prop.
    expect(page).not.toMatch(/initial=\{/);
    // The URL carries only the id — no name, phone or address ever enters it.
    const customerPage = read('src/app/(dashboard)/customers/[id]/page.tsx');
    expect(customerPage).toContain('href={`/orders/new?customerId=${customer.id}`}');
    expect(customerPage).not.toMatch(/orders\/new\?[^`]*(name|phone|address)/i);
  });

  it('adds the Create order action only with orders.create permission', () => {
    const customerPage = read('src/app/(dashboard)/customers/[id]/page.tsx');
    expect(customerPage).toContain("const canCreateOrder = user.isSuperAdmin || can(user, 'orders.create');");
    expect(customerPage).toMatch(/canCreateOrder \? \(\s*<Button asChild size="sm">/);
    expect(customerPage).toContain('Create order');
  });

  it('treats the prefill as a new order: initial stays the edit-mode switch', () => {
    const schema = read('src/features/orders/ui/forms/order-form-schema.ts');
    expect(schema).toContain('export type CustomerPrefill = CustomerMatch;');
    expect(schema).toContain('customerPrefill?: CustomerPrefill;');
    const hook = read('src/features/orders/ui/hooks/use-order-customer.ts');
    // Edits and exchanges win; the prefill only applies to brand-new orders.
    expect(hook).toContain('const prefill = initial || exchange ? null : (customerPrefill ?? null);');
    expect(hook).toContain('useState<CustomerMatch | null>(prefill)');
    const parent = read('src/features/orders/ui/hooks/use-order-form.ts');
    expect(parent).toContain('const isEdit = Boolean(initial);');
    expect(parent).not.toContain('isEdit = Boolean(initial || customerPrefill');
  });
});
