import 'server-only';

import * as Admin from '@/features/admin/server';;
import * as Auth from '@/features/auth/server';;
import * as Catalogue from '@/features/catalogue/server';;
import * as CataloguePickers from '@/features/catalogue/server';;
import * as Courier from '@/features/courier/server';;
import * as Customers from '@/features/customers/server';;
import * as InventoryAdjustments from '@/features/inventory/server';;
import * as InventoryTransfers from '@/features/inventory/server';;
import * as Notifications from '@/features/notifications/server';;
import * as Orders from '@/features/orders/server';;
import * as OrderPickers from '@/features/orders/server';;
import * as Payments from '@/features/payments/server';;
import * as Purchases from '@/features/purchases/server';;
import * as PurchasePickers from '@/features/purchases/server';;
import * as Reports from '@/features/reports/server';;
import * as Returns from '@/features/returns/server';;
import * as Settings from '@/features/settings/server';;
import * as Suppliers from '@/features/suppliers/server';;

import { ForbiddenError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';
import { getStoreContext, requireActiveStore } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';

export type ApiActionHandler = (input: unknown, user: SessionUser) => Promise<unknown>;

function field(input: unknown, key: string): unknown {
  return input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
}

/** Resolve picker availability within an explicitly selected accessible store. */
async function pickerStoreId(input: unknown, user: SessionUser): Promise<string | null> {
  const requested = field(input, 'storeId');
  if (requested === 'all') {
    if (!user.isSuperAdmin) throw new ForbiddenError('Only an administrator can view all stores.');
    return null;
  }
  if (typeof requested === 'string' && requested.length > 0) {
    await requireActiveStore(requested, user);
    return requested;
  }
  const context = await getStoreContext();
  if (context.isAllStores) return null;
  if (!context.activeStoreId) throw new ForbiddenError('No active store is assigned to this account.');
  await requireActiveStore(context.activeStoreId, user);
  return context.activeStoreId;
}

/** Exports must not be able to turn a caller-supplied storeIds filter into all-store data. */
async function scopedExportInput(input: unknown, user: SessionUser): Promise<unknown> {
  const payload = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const filters = new URLSearchParams(typeof payload.query === 'string' ? payload.query : '');
  const requestedStores = (filters.get('storeIds') ?? '').split(',').map((id) => id.trim()).filter(Boolean);

  if (requestedStores.includes('all')) {
    if (!user.isSuperAdmin || requestedStores.length !== 1) {
      throw new ForbiddenError('Only an administrator can export all stores.');
    }
    filters.delete('storeIds');
    return Reports.queueExportAction({ ...payload, query: filters.toString() });
  }

  if (payload.slug === 'purchase-costs' && !user.isSuperAdmin && !can(user, 'costs.view')) {
    throw new ForbiddenError('The purchase-costs report needs the costs.view permission.');
  }

  if (requestedStores.length > 0) {
    for (const storeId of requestedStores) await requireActiveStore(storeId, user);
  } else if (!user.isSuperAdmin) {
    const context = await getStoreContext();
    if (!context.activeStoreId) throw new ForbiddenError('No active store is assigned to this account.');
    requestedStores.push(context.activeStoreId);
  }

  if (requestedStores.length > 0) filters.set('storeIds', [...new Set(requestedStores)].join(','));
  else filters.delete('storeIds');
  return Reports.queueExportAction({ ...payload, query: filters.toString() });
}

/**
 * This registry deliberately delegates mutations to the existing Server Action
 * wrappers. Their Zod schemas, permission checks, store checks, audits,
 * transactions, idempotency, and status/stock rules therefore remain canonical.
 */
export const API_ACTIONS: Record<string, ApiActionHandler> = {
  'auth/change-password': Auth.changePasswordAction,

  'products/create': Catalogue.createProductAction,
  'products/update': Catalogue.updateProductAction,
  'products/archive': Catalogue.archiveProductAction,
  'products/restore': Catalogue.restoreProductAction,
  // Duplication no longer creates a record server-side; it only returns the
  // source data for a browser-side draft. The old `products/duplicate` create
  // action has been removed.
  'products/duplication-source': Catalogue.getProductDuplicationSourceAction,
  'products/export': Catalogue.exportProductsAction,
  'products/import/preview': Catalogue.previewProductImportAction,
  'products/import/commit': Catalogue.commitProductImportAction,
  'products/activate': Catalogue.activateProductAction,
  'products/deactivate': Catalogue.deactivateProductAction,
  'products/delete': Catalogue.deleteProductAction,
  'products/deletion-check': Catalogue.getProductDeletionCheckAction,
  'products/cart-options': Catalogue.getProductCartOptionsAction,
  'products/set-cost': Catalogue.setProductCostAction,

  'catalogue/search-stock-items': async (input, user) =>
    CataloguePickers.searchStockItemsAction({
      ...(input && typeof input === 'object' ? input : {}),
      storeId: await pickerStoreId(input, user),
    }),
  'orders/search-products': async (input, user) =>
    OrderPickers.searchOrderProductsAction({
      ...(input && typeof input === 'object' ? input : {}),
      storeId: await pickerStoreId(input, user),
    }),
  'orders/product-detail': (input) => OrderPickers.orderProductDetailAction(field(input, 'productId')),
  'orders/picker-availability': async (input, user) =>
    OrderPickers.orderPickerAvailabilityAction({
      ...(input && typeof input === 'object' ? input : {}),
      storeId: await pickerStoreId(input, user),
    }),
  'purchases/search-products': PurchasePickers.searchPurchaseProductsAction,
  'purchases/product-variants': (input) => PurchasePickers.purchaseProductVariantsAction(field(input, 'productId')),

  'inventory/adjustments/create': InventoryAdjustments.createAdjustmentAction,
  'inventory/transfers/create': InventoryTransfers.createTransferAction,
  'inventory/transfers/reverse': InventoryTransfers.reverseTransferAction,

  'purchases/create': Purchases.createPurchaseAction,
  'purchases/update': Purchases.updatePurchaseAction,
  'purchases/receive': Purchases.receivePurchaseAction,
  'purchases/edit-receipt': Purchases.editPurchaseReceiptAction,
  'purchases/delete-receipt': Purchases.deletePurchaseReceiptAction,
  'purchases/complete': Purchases.completePurchaseAction,

  'orders/create': Orders.createOrderAction,
  'orders/update': Orders.updateOrderAction,
  'orders/change-status': Orders.changeOrderStatusAction,
  'orders/cancel': Orders.cancelOrderAction,
  'orders/delete-cancelled': Orders.deleteOrderAction,
  'orders/stock-shortages': Orders.stockShortagesAction,
  'orders/change-line-status': Orders.recordLineStatusChangesAction,
  'orders/change-line-allocation': Orders.changeOrderLineAllocationAction,
  'orders/resolve-delivery-attention': Orders.resolveDeliveryAttentionAction,
  'orders/record-collected': Orders.recordCollectedAction,
  'orders/override-preview': Orders.overridePreviewAction,
  'orders/bulk-status-preview': Orders.previewBulkStatusAction,
  'orders/bulk-change-status': Orders.bulkOrderStatusAction,
  'orders/bulk-book-courier': Orders.bulkCourierBookingAction,
  'orders/bulk-book-confirmed': Orders.bulkBookAllConfirmedAction,
  'orders/refresh-version': Orders.refreshOrderVersionAction,

  'courier/save-account': Courier.saveCourierAccountAction,
  'courier/clear-account': Courier.clearCourierAccountAction,
  'courier/book-consignment': Courier.bookConsignmentAction,
  'courier/record-manual-tracking': Courier.recordManualConsignmentAction,
  'courier/cancel-consignment': Courier.cancelConsignmentAction,
  'courier/sync-status': Courier.syncCourierStatusAction,
  'courier/retry-webhook-event': Courier.retryCourierWebhookEventAction,
  'courier/simulate-demo-tick': Courier.simulateDemoTickAction,

  'customers/create': Customers.createCustomerAction,
  'customers/update': Customers.updateCustomerAction,
  'customers/archive': Customers.archiveCustomerAction,
  'customers/restore': Customers.restoreCustomerAction,
  'customers/delete': Customers.deleteCustomerAction,
  'customers/bulk-status': Customers.bulkCustomerStatusAction,
  'customers/lookup-by-phone': Customers.lookupCustomersAction,
  'customers/pending-orders-by-phone': Customers.pendingOrdersAction,
  'customers/search': Customers.searchCustomersAction,
  'customers/get': (input) => Customers.getCustomerAction(String(field(input, 'id') ?? '')),

  'returns/record-refund': Returns.recordRefundAction,
  'returns/create-exchange-order': Returns.createExchangeOrderAction,
  'returns/cancel-exchange-link': Returns.cancelExchangeAction,
  'returns/receive-return': Returns.markReturnedAction,
  'returns/cancel-exchange-order': Returns.cancelExchangeOrderAction,
  'returns/receive-exchange-goods': Returns.receiveExchangeGoodsAction,

  'payments/record-courier-payment': Payments.recordCourierPaymentAction,
  'payments/unallocate': Payments.unallocatePaymentAction,
  'payments/import-provider-payment': Payments.importCourierPaymentAction,
  'payments/verify-provider-payment': Payments.verifyCourierPaymentAction,
  'payments/resync-provider-payment': Payments.resyncCourierPaymentAction,
  'payments/add-delivery-charge': Payments.addDeliveryChargeAction,
  'payments/remove-order': Payments.removePaymentOrderAction,

  'reports/queue-export': (input, user) => scopedExportInput(input, user),
  'reports/process-export-queue': Reports.processExportQueueAction,

  'suppliers/create': Suppliers.createSupplierAction,
  'suppliers/update': Suppliers.updateSupplierAction,
  'suppliers/toggle-active': Suppliers.toggleSupplierAction,
  'suppliers/delete': Suppliers.deleteSupplierAction,

  'settings/save-general': Settings.saveGeneralSettingsAction,
  'settings/create-category': Settings.createCategoryAction,
  'settings/toggle-category': Settings.toggleCategoryAction,
  'settings/create-brand': Settings.createBrandAction,
  'settings/toggle-brand': Settings.toggleBrandAction,
  'settings/create-attribute': Settings.createAttributeAction,
  'settings/add-attribute-value': Settings.addAttributeValueAction,
  'settings/toggle-attribute': Settings.toggleAttributeAction,
  'settings/toggle-attribute-value': Settings.toggleAttributeValueAction,

  'admin/create-user': Admin.createUserAction,
  'admin/update-user': Admin.updateUserAction,
  'admin/reset-user-password': Admin.resetPasswordAction,
  'admin/create-role': Admin.createRoleAction,
  'admin/update-role': Admin.updateRoleAction,
  'admin/save-employee': Admin.saveEmployeeAction,
  'admin/toggle-employee': Admin.toggleEmployeeAction,

  'notifications/mark-read': (input) => Notifications.markNotificationReadAction(field(input, 'id')),
  'notifications/mark-all-read': () => Notifications.markAllNotificationsReadAction(),
};

export const API_ACTION_NAMES = Object.keys(API_ACTIONS).sort();
