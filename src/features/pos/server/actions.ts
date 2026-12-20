'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { priceTagSettingsSchema } from '@/features/pos/schemas/price-tag-settings.schema';
import { invoiceSettingsSchema } from '@/features/pos/schemas/invoice-settings.schema';
import { NotFoundError } from '@/lib/errors';
import { guardedAction } from '@/lib/action-guard';
import { buildOrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import { loadCourierInvoicePrintRows, searchCourierInvoiceOrders } from '@/features/pos/application/queries/courier-invoice';
import { getInvoiceSettings } from '@/features/pos/application/queries';
import { savePriceTagSettings, saveInvoiceSettings } from '@/features/pos/application/commands';
import { scanBarcode } from '@/features/pos/application/queries/barcode';
import { searchPriceTagVariants, type PriceTagVariantRow } from '@/features/pos/application/queries/price-tags';

export const savePriceTagSettingsAction = guardedAction(
  { permissions: ['pos.settings'], schema: priceTagSettingsSchema, module: 'settings', action: 'UPDATE_PRICE_TAG_SETTINGS', entityType: 'AppSetting' },
  async ({ input, user }) => {
    const result = await savePriceTagSettings(user, input);
    revalidatePath('/settings/price-tags');
    revalidatePath('/price-tags');
    return result;
  },
);

export const saveInvoiceSettingsAction = guardedAction(
  { permissions: ['pos.settings'], schema: invoiceSettingsSchema, module: 'settings', action: 'UPDATE_INVOICE_SETTINGS', entityType: 'AppSetting' },
  async ({ input, user }) => {
    const result = await saveInvoiceSettings(user, input);
    revalidatePath('/settings/invoice');
    revalidatePath('/orders');
    return result;
  },
);

const scanSchema = z.object({
  barcode: z.string().trim().min(1).max(32),
  storeId: z.string().min(1),
});

export type { ScannedVariantResult } from '@/features/pos/application/queries/barcode';
export type { PriceTagVariantRow };

/**
 * Exact barcode lookup for the desktop scanner.
 */
export const scanBarcodeAction = guardedAction(
  { permissions: ['orders.view'], schema: scanSchema, module: 'orders', action: 'BARCODE_SCAN_LOOKUP', entityType: 'StockItem' },
  async ({ input, user }) => scanBarcode(user, input),
);

export const getOrderInvoiceAction = guardedAction(
  { permissions: ['orders.view', 'invoices.print'], schema: z.object({ orderId: z.string().min(1) }), module: 'orders', action: 'INVOICE_VIEW', entityType: 'Order' },
  async ({ input }) => {
    const vm = await buildOrderInvoiceViewModel(input.orderId);
    if (!vm) throw new NotFoundError('Order not found.');
    return vm;
  },
);

const courierInvoiceSearchSchema = z.object({
  query: z.string().trim().max(120).default(''),
  storeId: z.string().trim().max(191).default(''),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const searchCourierInvoiceOrdersAction = guardedAction(
  { permissions: ['orders.view', 'invoices.print'], schema: courierInvoiceSearchSchema, module: 'orders', action: 'COURIER_INVOICE_SEARCH', entityType: 'Order' },
  async ({ input, user }) => searchCourierInvoiceOrders(user, { ...input, storeId: input.storeId || null }),
);

const courierInvoicePrintBatchSchema = z.object({
  orderIds: z.array(z.string().trim().min(1).max(191)).min(1).max(25),
});

export const loadCourierInvoicePrintBatchAction = guardedAction(
  { permissions: ['orders.view', 'invoices.print'], schema: courierInvoicePrintBatchSchema, module: 'orders', action: 'COURIER_INVOICE_BULK_PRINT', entityType: 'Order' },
  async ({ input, user }) => {
    const settings = await getInvoiceSettings();
    return loadCourierInvoicePrintRows(input.orderIds, user, settings.businessName);
  },
);

const priceTagSearchSchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(200).default(1),
});

export const searchPriceTagVariantsAction = guardedAction(
  { permissions: ['price_tags.print'], schema: priceTagSearchSchema, module: 'products', action: 'PRICE_TAG_SEARCH', entityType: 'StockItem' },
  async ({ input }) => searchPriceTagVariants(input),
);

