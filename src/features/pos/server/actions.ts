'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  resetPrintDocumentSettingsSchema,
  savePrintDocumentSettingsSchema,
} from '@/features/pos/schemas/printing-settings.schema';
import { NotFoundError } from '@/lib/errors';
import { guardedAction } from '@/lib/action-guard';
import { buildOrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import { loadCourierInvoicePrintRows, searchCourierInvoiceOrders } from '@/features/pos/application/queries/courier-invoice';
import { getPrintDocumentSettings } from '@/features/pos/application/queries';
import { resetPrintingDocumentSettings, savePrintingDocumentSettings } from '@/features/pos/application/commands';
import { scanBarcode } from '@/features/pos/application/queries/barcode';
import { searchPriceTagVariants, type PriceTagVariantRow } from '@/features/pos/application/queries/price-tags';

/**
 * Printing settings: one server action per operation for all four documents.
 *
 * `pos.settings` stays the only permission, the schema validates the selected
 * document's configuration with its own constraints, and the command records an
 * audit entry — the same architecture the two old settings pages used.
 */
export const savePrintSettingsAction = guardedAction(
  {
    permissions: ['pos.settings'],
    schema: savePrintDocumentSettingsSchema,
    module: 'settings',
    action: 'UPDATE_PRINT_SETTINGS',
    entityType: 'AppSetting',
  },
  async ({ input, user }) => {
    const result = await savePrintingDocumentSettings(user, input);
    revalidatePath('/settings/printing');
    revalidatePath('/settings/invoice');
    revalidatePath('/settings/price-tags');
    revalidatePath('/print/orders/[id]/invoice');
    revalidatePath('/print/orders/[id]/courier-label');
    revalidatePath('/orders');
    revalidatePath('/price-tags');
    return result;
  },
);

export const resetPrintSettingsAction = guardedAction(
  {
    permissions: ['pos.settings'],
    schema: resetPrintDocumentSettingsSchema,
    module: 'settings',
    action: 'RESET_PRINT_SETTINGS',
    entityType: 'AppSetting',
  },
  async ({ input, user }) => {
    const result = await resetPrintingDocumentSettings(user, input.document);
    revalidatePath('/settings/printing');
    revalidatePath('/print/orders/[id]/invoice');
    revalidatePath('/print/orders/[id]/courier-label');
    revalidatePath('/price-tags');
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
    const courierLabel = await getPrintDocumentSettings('courier-label');
    return loadCourierInvoicePrintRows(input.orderIds, user, courierLabel.brandName);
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
