import { describe, expect, it } from 'vitest';
import { mergeCartIntoLines } from '@/features/orders/ui/forms/cart-import';
import type { OrderDraftLine } from '@/features/orders/ui/components/order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/components/order-product-picker';
import type { HydratedCartPickerItem, PickerStockScope } from '@/features/orders/application/queries/picker';
import { draftFromPrefill } from '@/features/orders/ui/hooks/use-order-customer';
import type { CustomerPrefill } from '@/features/orders/ui/forms/order-form-schema';

/*
 * Cart import/merge behaviour and the customer-prefill draft. Importing uses
 * the existing order-line shapes: duplicate variants merge into the lines
 * already on the form, existing line edits (prices, discounts) survive, and
 * every monetary figure comes from the HYDRATED server record — the cart's
 * display snapshot is never charged. Unavailable items are surfaced as
 * issues, and the in-store stock rule is enforced exactly like the scanner's.
 */

const hydrated = (overrides: Partial<HydratedCartPickerItem> = {}): HydratedCartPickerItem => ({
  stockItemId: 'item-1',
  status: 'OK',
  variantId: 'variant-1',
  sku: 'SKU-1',
  productTitle: 'Canvas Shoe',
  variantLabel: 'Black / 40',
  imageUrl: null,
  unitPrice: '900.00',
  listPrice: '1000.00',
  chips: ['Black', '40'],
  productId: 'product-1',
  attributeSelection: { color: 'black', size: '40' },
  ...overrides,
});

const existingLine = (overrides: Partial<OrderDraftLine> = {}): OrderDraftLine => ({
  key: 'variant-1',
  stockItemId: 'item-1',
  sku: 'SKU-1',
  title: 'Canvas Shoe',
  variantLabel: 'Black / 40',
  imageUrl: null,
  chips: ['Black', '40'],
  available: 5,
  listPrice: '1000.00',
  quantity: '2',
  unitPrice: '850.00',
  discountType: 'PERCENT',
  discountValue: '10',
  ...overrides,
});

const existingPick = (overrides: Partial<PickedOrderLine> = {}): PickedOrderLine => ({
  variantId: 'variant-1',
  stockItemId: 'item-1',
  sku: 'SKU-1',
  productTitle: 'Canvas Shoe',
  variantLabel: 'Black / 40',
  imageUrl: null,
  chips: ['Black', '40'],
  unitPrice: '900.00',
  listPrice: '1000.00',
  quantity: 2,
  ...overrides,
});

const scopes = (figures: Record<string, { store: number; visible: number }>): Record<string, PickerStockScope> => figures;

describe('cart import into order lines', () => {
  it('adds a new line priced from the hydrated server record, not any stored snapshot', () => {
    const result = mergeCartIntoLines({
      lines: [],
      picked: [],
      hydrated: [hydrated()],
      requests: [{ stockItemId: 'item-1', quantity: 3 }],
      availability: scopes({ 'item-1': { store: 7, visible: 9 } }),
      inStore: false,
      snapshots: { 'item-1': { sku: 'STALE-SKU', productTitle: 'Stale title' } },
    });
    expect(result.lines).toHaveLength(1);
    const line = result.lines[0]!;
    expect(line.stockItemId).toBe('item-1');
    expect(line.sku).toBe('SKU-1');
    expect(line.quantity).toBe('3');
    // Current server price — the snapshot is display-only and never charged.
    expect(line.unitPrice).toBe('900.00');
    expect(line.listPrice).toBe('1000.00');
    expect(line.available).toBe(7);
    // A cart line carries no negotiated discount: it starts discount-free
    // (null type), never with an invented FIXED type and empty amount.
    expect(line.discountType).toBeNull();
    expect(line.discountValue).toBe('');
    expect(result.picked).toHaveLength(1);
    expect(result.picked[0]!.quantity).toBe(3);
    expect(result.addedLines).toBe(1);
    expect(result.addedUnits).toBe(3);
    expect(result.issues).toEqual([]);
  });

  it('merges a duplicate variant into the existing line, preserving its edited price and discount', () => {
    const result = mergeCartIntoLines({
      lines: [existingLine()],
      picked: [existingPick()],
      hydrated: [hydrated()],
      requests: [{ stockItemId: 'item-1', quantity: 3 }],
      availability: scopes({ 'item-1': { store: 9, visible: 9 } }),
      inStore: false,
    });
    expect(result.lines).toHaveLength(1);
    const line = result.lines[0]!;
    // Quantities add up …
    expect(line.quantity).toBe('5');
    // … and the operator's edits are untouched: import must never re-price an existing line.
    expect(line.unitPrice).toBe('850.00');
    expect(line.discountType).toBe('PERCENT');
    expect(line.discountValue).toBe('10');
    expect(line.listPrice).toBe('1000.00');
    expect(result.picked[0]!.quantity).toBe(5);
    expect(result.addedLines).toBe(0);
    expect(result.addedUnits).toBe(3);
  });

  it('surfaces invalid and inactive items as issues instead of adding them', () => {
    const result = mergeCartIntoLines({
      lines: [],
      picked: [],
      hydrated: [
        hydrated(),
        hydrated({ stockItemId: 'item-gone', status: 'INVALID', variantId: null, sku: null, productTitle: null, unitPrice: null, listPrice: null }),
        hydrated({ stockItemId: 'item-off', status: 'INACTIVE', variantId: null, sku: 'SKU-OFF', productTitle: 'Retired Shoe', unitPrice: null, listPrice: null }),
      ],
      requests: [
        { stockItemId: 'item-1', quantity: 1 },
        { stockItemId: 'item-gone', quantity: 2 },
        { stockItemId: 'item-off', quantity: 1 },
      ],
      availability: scopes({ 'item-1': { store: 4, visible: 4 } }),
      inStore: false,
      snapshots: { 'item-gone': { sku: 'GONE-SKU', productTitle: 'Deleted product' } },
    });
    expect(result.lines.map((line) => line.stockItemId)).toEqual(['item-1']);
    expect(result.issues).toHaveLength(2);
    const invalid = result.issues.find((issue) => issue.stockItemId === 'item-gone')!;
    expect(invalid.reason).toBe('INVALID');
    // The snapshot only names the unidentifiable item for the removal list.
    expect(invalid.sku).toBe('GONE-SKU');
    expect(invalid.productTitle).toBe('Deleted product');
    const inactive = result.issues.find((issue) => issue.stockItemId === 'item-off')!;
    expect(inactive.reason).toBe('INACTIVE');
    expect(inactive.sku).toBe('SKU-OFF');
  });

  it('refuses in-store items the store cannot cover — import never bypasses stock validation', () => {
    // New line with zero stock at the selected store: refused, like the scanner.
    const refused = mergeCartIntoLines({
      lines: [],
      picked: [],
      hydrated: [hydrated()],
      requests: [{ stockItemId: 'item-1', quantity: 1 }],
      availability: scopes({ 'item-1': { store: 0, visible: 6 } }),
      inStore: true,
    });
    expect(refused.lines).toHaveLength(0);
    expect(refused.issues[0]!.reason).toBe('OUT_OF_STOCK_IN_STORE');

    // Existing line whose merged quantity would exceed the store's stock:
    // not increased.
    const over = mergeCartIntoLines({
      lines: [existingLine()],
      picked: [existingPick()],
      hydrated: [hydrated()],
      requests: [{ stockItemId: 'item-1', quantity: 4 }],
      availability: scopes({ 'item-1': { store: 5, visible: 9 } }),
      inStore: true,
    });
    expect(over.lines[0]!.quantity).toBe('2');
    expect(over.issues[0]!.reason).toBe('OUT_OF_STOCK_IN_STORE');

    // Online orders may exceed stock exactly as they do when added by hand.
    const online = mergeCartIntoLines({
      lines: [],
      picked: [],
      hydrated: [hydrated()],
      requests: [{ stockItemId: 'item-1', quantity: 4 }],
      availability: scopes({ 'item-1': { store: 0, visible: 0 } }),
      inStore: false,
    });
    expect(online.lines).toHaveLength(1);
    expect(online.issues).toEqual([]);
  });
});

describe('customer prefill draft', () => {
  const prefill: CustomerPrefill = {
    id: 'customer-9',
    code: 'CUS-000009',
    name: 'Rahim Uddin',
    primaryPhone: '01712345678',
    altPhone: '01812345678',
    status: 'ACTIVE',
    orderCount: 4,
    lastOrderAt: null,
    defaultAddress: { addressLine: '9 Station Road', district: 'Bogra', upazila: 'Shibganj' },
    addresses: [
      { id: 'addr-1', label: 'Home', addressLine: '9 Station Road', district: 'Bogra', upazila: 'Shibganj', isDefault: true },
    ],
  };

  it('builds the draft exactly like picking a customer from search', () => {
    const draft = draftFromPrefill(prefill);
    expect(draft.id).toBe('customer-9');
    expect(draft.name).toBe('Rahim Uddin');
    expect(draft.phone).toBe('01712345678');
    expect(draft.altPhone).toBe('01812345678');
    expect(draft.address).toBe('9 Station Road');
    // "Bogra" lands on the canonical district list …
    expect(draft.district).toBe('Bogura');
    expect(draft.saveCustomer).toBe(true);
    expect(draft.note).toBe('');
  });

  it('drops an upazila that does not belong to the district and defaults to empty without a prefill', () => {
    const draft = draftFromPrefill({ ...prefill, defaultAddress: { addressLine: '1 Road', district: 'Bogra', upazila: 'NotReal' } });
    expect(draft.district).toBe('Bogura');
    expect(draft.upazila).toBe('');
    expect(draftFromPrefill(null)).toEqual({
      id: null,
      name: '',
      phone: '',
      altPhone: '',
      address: '',
      district: '',
      upazila: '',
      note: '',
      saveCustomer: true,
    });
  });
});
