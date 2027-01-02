'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  resetPrintDocumentSettingsSchema,
  savePrintDocumentSettingsSchema,
} from '@/features/pos/schemas/printing-settings.schema';
import { NotFoundError } from '@/lib/errors';

import { buildOrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import {
  countReadyToDispatchPrintable,
  listReadyToDispatchPrintableIds,
  loadCourierInvoicePrintRows,
  orderCourierLabelPrintIds,
  searchCourierInvoiceOrders,
} from '@/features/pos/application/queries/courier-invoice';
import { getPrintDocumentSettings } from '@/features/pos/application/queries';
import { resetPrintingDocumentSettings, savePrintingDocumentSettings } from '@/features/pos/application/commands';
import { scanBarcode } from '@/features/pos/application/queries/barcode';
import { searchPriceTagVariants, type PriceTagVariantRow } from '@/features/pos/application/queries/price-tags';
import { searchVariantLabelVariants, type VariantLabelVariantRow } from '@/features/pos/application/queries/variant-labels';
import { storeAction } from '@/lib/action-guard';

/**
 * Printing settings: one server action per operation for all four documents.
 *
 * `pos.settings` stays the only permission, the schema validates the selected
 * document's configuration with its own constraints, and the command records an
 * audit entry — the same architecture the two old settings pages used.
 */
export const savePrintSettingsAction = storeAction({
    permissions: ['printing.settings.manage'],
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
    revalidatePath('/catalogue/price-tags/setting');
    revalidatePath('/print/orders/[id]/invoice');
    revalidatePath('/print/orders/[id]/courier-label');
    revalidatePath('/orders');
    revalidatePath('/price-tags');
    revalidatePath('/inventory/rack-labels');
    revalidatePath('/variant-labels');
    return result;
  },
);

export const resetPrintSettingsAction = storeAction({
    permissions: ['printing.settings.manage'],
    schema: resetPrintDocumentSettingsSchema,
    module: 'settings',
    action: 'RESET_PRINT_SETTINGS',
    entityType: 'AppSetting',
  },
  async ({ input, user }) => {
    const result = await resetPrintingDocumentSettings(user, input.document);
    revalidatePath('/settings/printing');
    revalidatePath('/catalogue/price-tags/setting');
    revalidatePath('/print/orders/[id]/invoice');
    revalidatePath('/print/orders/[id]/courier-label');
    revalidatePath('/price-tags');
    revalidatePath('/inventory/rack-labels');
    revalidatePath('/variant-labels');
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
export const scanBarcodeAction = storeAction({ permissions: ['orders.view'], schema: scanSchema, module: 'orders', action: 'BARCODE_SCAN_LOOKUP', entityType: 'StockItem' },
  async ({ input, user }) => scanBarcode(user, input),
);

export const getOrderInvoiceAction = storeAction({ permissions: ['orders.view', 'invoices.print'], schema: z.object({ orderId: z.string().min(1) }), module: 'orders', action: 'INVOICE_VIEW', entityType: 'Order' },
  async ({ input }) => {
    const vm = await buildOrderInvoiceViewModel(input.orderId);
    if (!vm) throw new NotFoundError('Order not found.');
    return vm;
  },
);

const courierInvoiceSearchSchema = z.object({
  query: z.string().trim().max(120).default(''),
  // One concrete store per search: there is deliberately no All Stores option,
  // so a job can never begin across stores.
  storeId: z.string().trim().min(1).max(191),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const searchCourierInvoiceOrdersAction = storeAction({ permissions: ['orders.view', 'invoices.print'], schema: courierInvoiceSearchSchema, module: 'orders', action: 'COURIER_INVOICE_SEARCH', entityType: 'Order' },
  async ({ input, user }) => searchCourierInvoiceOrders(user, { ...input, storeId: input.storeId }),
);

const courierInvoicePrintBatchSchema = z.object({
  orderIds: z.array(z.string().trim().min(1).max(191)).min(1).max(25),
  // The store scope is re-validated on the server per batch: an order from any
  // other store is rejected even when the user has access to both stores.
  storeId: z.string().trim().min(1).max(191),
});

// The whole print job has no size cap (batches stay capped at 25); the
// sequence resolution validates the complete selection in one server sweep.
const courierInvoiceSequenceSchema = z.object({
  orderIds: z.array(z.string().trim().min(1).max(191)).min(1),
  storeId: z.string().trim().min(1).max(191),
});

export const loadCourierInvoicePrintBatchAction = storeAction({ permissions: ['orders.view', 'invoices.print'], schema: courierInvoicePrintBatchSchema, module: 'orders', action: 'COURIER_INVOICE_BULK_PRINT', entityType: 'Order' },
  async ({ input, user }) => {
    const courierLabel = await getPrintDocumentSettings('courier-label');
    return loadCourierInvoicePrintRows(input.orderIds, user, courierLabel.brandName, input.storeId);
  },
);

/**
 * Resolves the complete selected print set into the canonical order sequence
 * before any print batch is loaded: the returned id list is the print job's
 * sequence, independent of checkbox order or search-result display order.
 */
export const orderCourierLabelPrintIdsAction = storeAction({ permissions: ['orders.view', 'invoices.print'], schema: courierInvoiceSequenceSchema, module: 'orders', action: 'COURIER_INVOICE_PRINT_SEQUENCE', entityType: 'Order' },
  async ({ input, user }) => orderCourierLabelPrintIds(input.orderIds, user, input.storeId),
);

const printAllStoreSchema = z.object({ storeId: z.string().trim().min(1).max(191) });

/**
 * Print all: eligibility bookkeeping for the selected store. The counts are
 * computed server-side from the READY_TO_DISPATCH queue — the client's page,
 * filters, and card selection never feed this workflow.
 */
export const printAllReadyToDispatchSummaryAction = storeAction({ permissions: ['orders.view', 'invoices.print'], schema: printAllStoreSchema, module: 'orders', action: 'COURIER_LABEL_PRINT_ALL_SUMMARY', entityType: 'Order' },
  async ({ input, user }) => countReadyToDispatchPrintable(user, input.storeId),
);

const printAllIdPageSchema = printAllStoreSchema.extend({
  cursor: z.object({ createdAt: z.string().min(1), orderDate: z.string().min(1), id: z.string().min(1) }).nullish(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/**
 * One deterministic page of the complete Print-all eligible set. Selection is
 * entirely server-side (store access, exact READY_TO_DISPATCH, non-cancelled
 * order, active non-cancelled consignment, non-empty consignment ID); the
 * client only walks the cursor so bounded batches stay bounded.
 */
export const listPrintAllReadyToDispatchIdsAction = storeAction({ permissions: ['orders.view', 'invoices.print'], schema: printAllIdPageSchema, module: 'orders', action: 'COURIER_LABEL_PRINT_ALL_IDS', entityType: 'Order' },
  async ({ input, user }) => listReadyToDispatchPrintableIds(user, input.storeId, {
    cursor: input.cursor ? { createdAt: new Date(input.cursor.createdAt), orderDate: new Date(input.cursor.orderDate), id: input.cursor.id } : undefined,
    limit: input.limit,
  }),
);

const priceTagSearchSchema = z.object({
  q: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(200).default(1),
});

export const searchPriceTagVariantsAction = storeAction({ permissions: ['price_tags.print'], schema: priceTagSearchSchema, module: 'products', action: 'PRICE_TAG_SEARCH', entityType: 'StockItem' },
  async ({ input }) => searchPriceTagVariants(input),
);

export type { VariantLabelVariantRow };

export const searchVariantLabelVariantsAction = storeAction({ permissions: ['price_tags.print'], schema: priceTagSearchSchema, module: 'products', action: 'VARIANT_LABEL_SEARCH', entityType: 'StockItem' },
  async ({ input }) => searchVariantLabelVariants(input),
);
