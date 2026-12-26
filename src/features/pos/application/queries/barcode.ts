import 'server-only';

import { prisma } from '@/lib/db';
import { DomainError, ValidationError, NotFoundError } from '@/lib/errors';
import { isValidEan13 } from '@/lib/barcode';
import { can } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import type { SessionUser } from '@/lib/auth/session';


export type ScannedVariantResult = {
  variantId: string;
  stockItemId: string;
  /** Owning product — lets the order form load the product's variant axes for in-place attribute editing. */
  productId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  barcode: string;
  unitPrice: string;
  listPrice: string;
  available: number;
  isActive: boolean;
  productStatus: string;
};

/**
 * Exact barcode lookup for the desktop scanner. Enforces server-side validation
 * and returns the sellable stock item + current store availability.
 */

/**
 * Exact barcode lookup for the desktop scanner. Enforces server-side validation
 * and returns the sellable stock item + current store availability.
 */
export async function scanBarcode(user: SessionUser, input: { barcode: string; storeId: string }): Promise<ScannedVariantResult> {
    if (!user.isSuperAdmin && !can(user, 'orders.create') && !can(user, 'orders.edit')) {
      throw new DomainError('You do not have permission to add products to orders.', 'FORBIDDEN');
    }
    // Normalize: keep leading zeros, strip whitespace only.
    const barcode = input.barcode.trim();
    if (!/^\d{13}$/.test(barcode)) {
      throw new ValidationError('Invalid barcode format. Expected a 13-digit EAN-13 barcode.');
    }
    if (!isValidEan13(barcode)) {
      throw new ValidationError('Invalid barcode check digit.');
    }

    const stockItem = await prisma.stockItem.findUnique({
      where: { barcode },
      select: {
        id: true,
        sku: true,
        barcode: true,
        isActive: true,
        variantId: true,
        title: true,
        variantLabel: true,
        listPrice: true,
        sellingPrice: true,
        discountPrice: true,
        imageUrl: true,
        product: { select: { id: true, title: true, status: true, primaryImage: true } },
        variant: {
          select: {
            id: true,
            label: true,
            isActive: true,
            imageUrl: true,
            sellingPrice: true,
            discountPrice: true,
          },
        },
      },
    });

    if (!stockItem) {
      throw new NotFoundError('No product variant matches this barcode.');
    }

    const variantActive = stockItem.variant ? stockItem.variant.isActive : true;
    if (!stockItem.isActive || !variantActive) {
      throw new ValidationError('This barcode belongs to an unavailable or archived variant.');
    }
    if (stockItem.product.status !== 'ACTIVE') {
      throw new ValidationError('This product is not active.');
    }

    // Store access: respect the same store scope as order creation.
    if (!user.isSuperAdmin && !assignedStoreIds(user).includes(input.storeId)) {
      throw new DomainError('You do not have access to this store.', 'FORBIDDEN');
    }
    const store = await prisma.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, deletedAt: true } });
    if (!store || !store.isActive || store.deletedAt) throw new ValidationError('Selected store is not available.');

    // Available is a stored sellable bucket; Booked units are not sellable.
    const availableBalance = await prisma.inventoryBalance.findUnique({
      where: { stockItemId_bucket_storeId: { stockItemId: stockItem.id, storeId: input.storeId, bucket: 'AVAILABLE' } },
      select: { quantity: true },
    });
    const available = Math.max(0, availableBalance?.quantity ?? 0);

    const variantLabel = stockItem.variant?.label ?? stockItem.variantLabel ?? null;
    const imageUrl = stockItem.variant?.imageUrl ?? stockItem.imageUrl ?? stockItem.product.primaryImage ?? null;
    const unitPrice = (stockItem.discountPrice ?? stockItem.sellingPrice).toString();
    const listPrice = stockItem.listPrice.toString();

    // The picker uses variant.id as line identity for variant products, and `stock-${stockItemId}` for regular products.
    const variantId = stockItem.variant?.id ?? `stock-${stockItem.id}`;

    return {
      variantId,
      stockItemId: stockItem.id,
      productId: stockItem.product.id,
      sku: stockItem.sku,
      productTitle: stockItem.product.title,
      variantLabel: variantLabel && variantLabel !== 'Default' ? variantLabel : null,
      imageUrl,
      barcode: stockItem.barcode!,
      unitPrice,
      listPrice,
      available,
      isActive: stockItem.isActive,
      productStatus: stockItem.product.status,
    } satisfies ScannedVariantResult;
}
