'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { guardedAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { DomainError, ValidationError, NotFoundError } from '@/lib/errors';
import { priceTagSettingsSchema, PRICE_TAG_SETTINGS_KEY } from '@/features/pos/price-tag-settings';
import { invoiceSettingsSchema, INVOICE_SETTINGS_KEY } from '@/features/pos/invoice-settings';
import { isValidEan13 } from '@/lib/barcode';
import { buildOrderInvoiceViewModel } from '@/features/pos/invoice';

export const savePriceTagSettingsAction = guardedAction(
  { permissions: ['pos.settings'], schema: priceTagSettingsSchema, module: 'settings', action: 'UPDATE_PRICE_TAG_SETTINGS', entityType: 'AppSetting' },
  async ({ input, user }) => {
    await prisma.appSetting.upsert({
      where: { key: PRICE_TAG_SETTINGS_KEY },
      create: { key: PRICE_TAG_SETTINGS_KEY, value: input },
      update: { value: input },
    });
    await recordActivity(prisma, user, {
      module: 'settings',
      action: 'PRICE_TAG_SETTINGS_UPDATED',
      entityType: 'AppSetting',
      entityRef: PRICE_TAG_SETTINGS_KEY,
      afterData: input as object,
    });
    revalidatePath('/settings/price-tags');
    revalidatePath('/price-tags');
    return { saved: true };
  },
);

export const saveInvoiceSettingsAction = guardedAction(
  { permissions: ['pos.settings'], schema: invoiceSettingsSchema, module: 'settings', action: 'UPDATE_INVOICE_SETTINGS', entityType: 'AppSetting' },
  async ({ input, user }) => {
    await prisma.appSetting.upsert({
      where: { key: INVOICE_SETTINGS_KEY },
      create: { key: INVOICE_SETTINGS_KEY, value: input },
      update: { value: input },
    });
    await recordActivity(prisma, user, {
      module: 'settings',
      action: 'INVOICE_SETTINGS_UPDATED',
      entityType: 'AppSetting',
      entityRef: INVOICE_SETTINGS_KEY,
      afterData: { businessName: input.businessName, thermalPaperWidthMm: input.thermalPaperWidthMm, normalPaperSize: input.normalPaperSize },
    });
    revalidatePath('/settings/invoice');
    revalidatePath('/orders');
    return { saved: true };
  },
);

const scanSchema = z.object({
  barcode: z.string().trim().min(1).max(32),
  storeId: z.string().min(1),
});

export type ScannedVariantResult = {
  variantId: string;
  stockItemId: string;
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
export const scanBarcodeAction = guardedAction(
  { permissions: ['orders.view'], schema: scanSchema, module: 'orders', action: 'BARCODE_SCAN_LOOKUP', entityType: 'StockItem' },
  async ({ input, user }) => {
    if (!user.isAdministrator && !user.permissions.has('orders.create') && !user.permissions.has('orders.edit')) {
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
    if (!user.isAdministrator && !user.storeIds.includes(input.storeId)) {
      throw new DomainError('You do not have access to this store.', 'FORBIDDEN');
    }
    const store = await prisma.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true } });
    if (!store || !store.isActive) throw new ValidationError('Selected store is not available.');

    // Availability is the On-hand bucket minus the Booked bucket (policy §9).
    const balances = await prisma.inventoryBalance.findMany({
      where: { stockItemId: stockItem.id, storeId: input.storeId, bucket: { in: ['ON_HAND', 'BOOKED'] } },
      select: { bucket: true, quantity: true },
    });
    const onHand = balances.find((row) => row.bucket === 'ON_HAND')?.quantity ?? 0;
    const booked = balances.find((row) => row.bucket === 'BOOKED')?.quantity ?? 0;
    const available = Math.max(0, onHand - booked);

    const variantLabel = stockItem.variant?.label ?? stockItem.variantLabel ?? null;
    const imageUrl = stockItem.variant?.imageUrl ?? stockItem.imageUrl ?? stockItem.product.primaryImage ?? null;
    const unitPrice = (stockItem.discountPrice ?? stockItem.sellingPrice).toString();
    const listPrice = stockItem.listPrice.toString();

    // The picker uses variant.id as line identity for variant products, and `stock-${stockItemId}` for regular products.
    const variantId = stockItem.variant?.id ?? `stock-${stockItem.id}`;

    return {
      variantId,
      stockItemId: stockItem.id,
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
  },
);

export const getOrderInvoiceAction = guardedAction(
  { permissions: ['orders.view', 'invoices.print'], schema: z.object({ orderId: z.string().min(1) }), module: 'orders', action: 'INVOICE_VIEW', entityType: 'Order' },
  async ({ input }) => {
    const vm = await buildOrderInvoiceViewModel(input.orderId);
    if (!vm) throw new NotFoundError('Order not found.');
    return vm;
  },
);

const priceTagSearchSchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(200).default(1),
});

export type PriceTagVariantRow = {
  stockItemId: string;
  variantId: string | null;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  barcode: string | null;
  sellingPrice: string;
  discountPrice: string | null;
  effectivePrice: string;
  imageUrl: string | null;
  isActive: boolean;
  productStatus: string;
};

export const searchPriceTagVariantsAction = guardedAction(
  { permissions: ['price_tags.print'], schema: priceTagSearchSchema, module: 'products', action: 'PRICE_TAG_SEARCH', entityType: 'StockItem' },
  async ({ input }) => {
    const q = (input.q ?? '').trim();
    const pageSize = 24;
    const where: Prisma.StockItemWhereInput = {
      ...(q
        ? {
            OR: [
              { sku: { contains: q } },
              { barcode: { contains: q } },
              { title: { contains: q } },
              { variantLabel: { contains: q } },
              { product: { is: { title: { contains: q } } } },
              { product: { is: { baseSku: { contains: q } } } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      prisma.stockItem.findMany({
        where,
        orderBy: [{ product: { title: 'asc' } }, { sku: 'asc' }],
        skip: (input.page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          sku: true,
          barcode: true,
          variantId: true,
          variantLabel: true,
          title: true,
          sellingPrice: true,
          discountPrice: true,
          imageUrl: true,
          isActive: true,
          product: { select: { title: true, status: true, primaryImage: true } },
          variant: { select: { label: true, isActive: true, imageUrl: true } },
        },
      }),
      prisma.stockItem.count({ where }),
    ]);

    const mapped: PriceTagVariantRow[] = rows.map((row) => {
      const effective = row.discountPrice ?? row.sellingPrice;
      return {
        stockItemId: row.id,
        variantId: row.variantId ?? null,
        productTitle: row.product.title,
        variantLabel: row.variant?.label ?? row.variantLabel ?? null,
        sku: row.sku,
        barcode: row.barcode ?? null,
        sellingPrice: row.sellingPrice.toString(),
        discountPrice: row.discountPrice?.toString() ?? null,
        effectivePrice: effective.toString(),
        imageUrl: row.variant?.imageUrl ?? row.imageUrl ?? row.product.primaryImage ?? null,
        isActive: row.isActive && (row.variant ? row.variant.isActive : true),
        productStatus: row.product.status,
      };
    });

    return { rows: mapped, total, page: input.page, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
  },
);
