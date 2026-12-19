import { describe, expect, it } from 'vitest';
import { createProductSchema, updateProductSchema } from '@/features/catalogue/schemas/catalogue.schema';
import { customerSchema } from '@/features/customers/schemas/customers.schema';
import { createAdjustmentSchema } from '@/features/inventory/schemas/inventory.schema';
import { createTransferSchema, reverseTransferSchema } from '@/features/inventory/schemas/transfer.schema';
import { completePurchaseSchema, purchaseSchema, purchaseHeaderSchema, receivePurchaseSchema } from '@/features/purchases/schemas/purchases.schema';
import { attributeValueSchema, brandSchema, categorySchema } from '@/features/settings/schemas/settings.schema';

/**
 * A cleared input reaches the server action as `null`, not as a missing key:
 * React serialises `undefined` fields of a form object as `null` when the action
 * is invoked, and controlled inputs reset to `null` when a user empties them.
 * Every optional field therefore has to accept null and normalise it, or the
 * user gets "Invalid input: expected string, received null" for a blank box.
 */
const rejections = (result: {
  success: boolean;
  error?: { issues: Array<{ path: PropertyKey[]; message: string }> };
}) =>
  result.success
    ? []
    : (result.error?.issues ?? []).map((issue) => `${issue.path.join('.') || '_form'}: ${issue.message}`);

describe('cleared optional fields are accepted with null in every form', () => {
  it('creates and updates a product with null optional fields', () => {
    const base = {
      title: 'Canvas Tote',
      baseSku: 'TOTE-001',
      productType: 'REGULAR' as const,
      categoryId: 'cat-1',
      brandId: null,
      description: null,
      sellingPrice: '1200.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [{ url: 'https://example.com/a.jpg', alt: null }],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [],
      /* A REGULAR product carries no variant rows; clear fields on a variant product below. */
      variants: [],
    };
    const created = createProductSchema.safeParse({ ...base, idempotencyKey: undefined });
    expect(rejections(created)).toEqual([]);
    const updated = updateProductSchema.safeParse({ ...base, productId: 'p1', expectedVersion: 3 });
    expect(rejections(updated)).toEqual([]);
  });

  it('keeps a variant id optional when a new variant row is added', () => {
    const parsed = createProductSchema.safeParse({
      title: 'Two Pack',
      baseSku: 'TP-1',
      productType: 'VARIANT',
      categoryId: 'cat-1',
      brandId: null,
      description: null,
      sellingPrice: '500.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: ['attr-1'],
      variants: [
        { id: null, sku: 'TP-1-M', label: null, attributeValueIds: { 'attr-1': 'val-1' }, sellingPrice: '500.00', cost: '300.00', isActive: true },
      ],
    });
    expect(rejections(parsed)).toEqual([]);
  });

  it('creates a customer with null optional fields including an unsaved address', () => {
    const parsed = customerSchema.safeParse({
      name: 'Rahim Uddin',
      primaryPhone: '01712345678',
      altPhone: null,
      email: null,
      notes: null,
      addresses: [
        { id: null, label: null, addressLine: '12 Station Road', district: 'Bogura', upazila: null, postCode: null, isDefault: true },
      ],
    });
    expect(rejections(parsed)).toEqual([]);
  });

  it('creates a posted inventory adjustment with a null note', () => {
    // Adjustments move quantity between ledger buckets (policy §9); there is no
    // direction flag any more, the bucket pair is the direction.
    const parsed = createAdjustmentSchema.safeParse({
      storeId: 'store-1',
      reasonKind: 'WRITE_OFF',
      reason: 'Damaged in transit',
      note: null,
      lines: [{ stockItemId: 'item-1', sourceBucket: 'DAMAGED', destinationBucket: 'LOST', quantity: 2, reason: null }],
      post: true,
    });
    expect(rejections(parsed)).toEqual([]);
  });

  it('creates and reverses a transfer with null notes', () => {
    expect(
      rejections(
        createTransferSchema.safeParse({
          fromStoreId: 'store-1',
          toStoreId: 'store-2',
          transferDate: null,
          note: null,
          lines: [{ stockItemId: 'item-1', quantity: 2 }],
        }),
      ),
    ).toEqual([]);
    expect(rejections(reverseTransferSchema.safeParse({ transferId: 't1', reason: 'Wrong store selected' }))).toEqual([]);
  });

  it('creates, edits, receives and completes a purchase with null vendor details', () => {
    const header = {
      vendorId: null,
      vendorName: null,
      vendorContactPerson: null,
      vendorPhone: null,
      vendorEmail: null,
      vendorAddress: null,
      invoiceNo: null,
      declaredTotal: null,
      extraCharge: null,
      note: null,
    };
    expect(
      rejections(
        purchaseSchema.safeParse({
          ...header,
          storeId: 'store-1',
          purchaseDate: '',
          lines: [{ stockItemId: 'item-1', quantity: 3, unitCost: null }],
        }),
      ),
    ).toEqual([]);
    expect(rejections(purchaseHeaderSchema.safeParse({ ...header, purchaseId: 'p1', expectedVersion: 1, purchaseDate: '' }))).toEqual([]);
    expect(
      rejections(
        receivePurchaseSchema.safeParse({
          purchaseId: 'p1',
          receivedAt: '',
          note: null,
          lines: [{ purchaseLineId: 'l1', quantity: 3, unitCost: '250.00' }],
        }),
      ),
    ).toEqual([]);
    expect(
      rejections(
        receivePurchaseSchema.safeParse({
          purchaseId: 'p1',
          receivedAt: '',
          note: null,
          lines: [{ purchaseLineId: 'l1', quantity: 3 }],
        }),
      ),
    ).toEqual([]);
    // Completing a purchase writes off the unreceived quantity; the reason is optional.
    expect(rejections(completePurchaseSchema.safeParse({ purchaseId: 'p1', reason: null }))).toEqual([]);
  });

  it('creates settings entries with null parent, description and attribute values', () => {
    expect(rejections(categorySchema.safeParse({ name: 'Footwear', parentId: null, isActive: true }))).toEqual([]);
    expect(rejections(brandSchema.safeParse({ name: 'Bata' }))).toEqual([]);
    expect(rejections(attributeValueSchema.safeParse({ attributeId: 'a1', value: '42' }))).toEqual([]);
  });
});
