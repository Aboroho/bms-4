import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { PurchaseForm, type PurchaseFormInitial } from '@/features/purchases/ui/components//purchase-form';

/*
 * Purchase draft isolation (create vs edit).
 *
 * The create form keeps its browser-local recovery draft: it is restored on
 * mount, persisted while typing, cleared on success, and never (re)created by
 * a pristine or just-reset form.
 *
 * The EDIT form loads exclusively from the server: it must neither read nor
 * write `bms-purchase-draft` — an unsaved CREATE draft must not overwrite an
 * existing purchase's form, and editing must not leak values into the create
 * draft slot. (Receipt drafts are unrelated, server-side records.)
 */

const DRAFT_KEY = 'bms-purchase-draft';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn(), replace: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

const createPurchaseAction = vi.fn();
const savePurchaseEditAction = vi.fn();

vi.mock('@/features/purchases/server/actions', async () => {
  const actual = await vi.importActual<typeof import('@/features/purchases/server/actions')>(
    '@/features/purchases/server/actions',
  ).catch(() => ({}) as Record<string, never>);
  return {
    ...actual,
    createPurchaseAction: (...args: unknown[]) => createPurchaseAction(...args),
    savePurchaseEditAction: (...args: unknown[]) => savePurchaseEditAction(...args),
  };
});

const STORES = [{ id: 'store-1', name: 'Main warehouse' }];

function draftProduct() {
  return {
    productId: 'prod-1',
    title: 'Drafted Canvas Tote',
    baseSku: 'TOTE-1',
    imageUrl: null,
    categoryName: 'Bags',
    brandName: null,
    baseCost: '',
    attributes: [],
    variants: [
      {
        stockItemId: 'stock-1',
        sku: 'TOTE-1-BLACK',
        label: 'Black',
        chips: ['Black'],
        attributes: [],
        imageUrl: null,
        defaultUnitCost: '250.00',
        quantity: '3',
        unitCost: '',
      },
    ],
  };
}

function editInitial(overrides: Partial<PurchaseFormInitial> = {}): PurchaseFormInitial {
  return {
    purchaseId: 'purchase-1',
    code: 'PUR-0001',
    expectedVersion: 3,
    hasReceipts: false,
    storeId: 'store-1',
    purchaseDate: '2026-01-15',
    vendorId: '',
    vendorName: 'Existing vendor',
    vendorContactPerson: '',
    vendorPhone: '',
    vendorEmail: '',
    vendorAddress: '',
    invoiceNo: '',
    declaredTotal: '',
    extraCharge: '',
    note: '',
    products: [],
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  createPurchaseAction.mockReset();
  savePurchaseEditAction.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('purchase create form: local draft lifecycle', () => {
  it('restores a saved draft with the recovery banner', () => {
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ savedAt: Date.now(), data: { values: { note: 'half-typed' }, products: [draftProduct()] } }),
    );
    render(
      <PurchaseForm stores={STORES} activeStoreId="store-1" showCosts categories={[]} brands={[]} />,
    );
    expect(screen.getByText('Draft restored')).toBeTruthy();
    expect(screen.getByText(/Unsaved entries from this browser were recovered/)).toBeTruthy();
    // The drafted product line is back, quantity included.
    expect(screen.getByText('Drafted Canvas Tote')).toBeTruthy();
    expect(screen.getByDisplayValue('half-typed')).toBeTruthy();
  });

  it('a pristine visit writes nothing into the draft slot', async () => {
    render(
      <PurchaseForm stores={STORES} activeStoreId="store-1" showCosts categories={[]} brands={[]} />,
    );
    await waitFor(() => {
      expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
    // Even after the persist effect would have run, the slot stays empty.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('typing into a header field persists a meaningful draft', async () => {
    render(
      <PurchaseForm stores={STORES} activeStoreId="store-1" showCosts categories={[]} brands={[]} />,
    );
    fireEvent.change(screen.getByLabelText('Vendor name on this purchase'), {
      target: { value: 'Typed vendor' },
    });
    await waitFor(() => {
      expect(window.localStorage.getItem(DRAFT_KEY)).not.toBeNull();
    });
    const saved = JSON.parse(window.localStorage.getItem(DRAFT_KEY)!);
    expect(saved.data.values.vendorName).toBe('Typed vendor');
  });
});

describe('purchase edit form: no draft read, no draft write', () => {
  it('ignores an existing create draft: no banner, untouched slot, server values only', async () => {
    const stored = JSON.stringify({
      savedAt: Date.now(),
      data: { values: { note: 'unsaved create note', vendorName: 'create-form vendor' }, products: [draftProduct()] },
    });
    window.localStorage.setItem(DRAFT_KEY, stored);

    render(
      <PurchaseForm
        stores={STORES}
        activeStoreId="store-1"
        showCosts
        suppliers={[]}
        categories={[]}
        brands={[]}
        initial={editInitial()}
      />,
    );
    // No create-draft recovery banner on the edit form.
    expect(screen.queryByText('Draft restored')).toBeNull();
    // The form shows the server's values, never the draft's.
    expect(screen.getByDisplayValue('Existing vendor')).toBeTruthy();
    expect(screen.queryByDisplayValue('create-form vendor')).toBeNull();
    expect(screen.queryByText('Drafted Canvas Tote')).toBeNull();

    // Typing on the edit form must not write the create-draft slot.
    fireEvent.change(screen.getByLabelText('Vendor name on this purchase'), {
      target: { value: 'edited on the server copy' },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(window.localStorage.getItem(DRAFT_KEY)).toBe(stored);
  });

  it('an edit with existing lines renders them without creating any draft state', async () => {
    render(
      <PurchaseForm
        stores={STORES}
        activeStoreId="store-1"
        showCosts
        suppliers={[]}
        categories={[]}
        brands={[]}
        initial={editInitial({
          products: [
            {
              productId: 'prod-9',
              title: 'Purchased before',
              baseSku: 'OLD-9',
              imageUrl: null,
              categoryName: 'Bags',
              brandName: null,
              baseCost: '',
              attributes: [],
              variants: [
                {
                  lineId: 'line-9',
                  minQuantity: 2,
                  stockItemId: 'stock-9',
                  sku: 'OLD-9-DEFAULT',
                  label: 'Default',
                  chips: [],
                  attributes: [],
                  imageUrl: null,
                  defaultUnitCost: null,
                  quantity: '4',
                  unitCost: '',
                },
              ],
            },
          ],
        })}
      />,
    );
    expect(screen.getByText('Purchased before')).toBeTruthy();
    expect(screen.getByDisplayValue('4')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
  });
});
