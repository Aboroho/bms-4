import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireStoreAccess, type SessionUser } from '@/lib/auth/session';
import { REPORTS, REPORT_CATEGORIES, REPORT_RANGE_PRESETS } from '@/features/reports/shared';
import { listExports } from '@/features/reports/server';
import { transferStoreOptions } from '@/features/inventory/server';
import { getCatalogueOptions } from '@/features/catalogue/server';
import { orderProfitDetail } from '@/features/reports/server';
import { getReturnContext, getExchangeDraft, listReturns } from '@/features/returns/server';
import { purchasePickerFilters } from '@/features/purchases/server';
import { activeSupplierOptions } from '@/features/suppliers/server';
import { paymentProviders, unsettledSummary } from '@/features/payments/server';
import { listUsers, listRoles, listStores, listEmployees } from '@/features/admin/server';
import { listCatalogueSettings } from '@/features/settings/server';
import { getCourierSettings, recentCourierEvents, demoParcelsAwaitingEvent } from '@/features/courier/server';
import { getSettings } from '@/lib/settings';
import { listNotifications } from '@/features/notifications/server';
import { requireApiPermission, requireAnyApiPermission } from '@/lib/api/http';
import { NotFoundError } from '@/lib/errors';
import { enumText, requiredText, scopedStoreContext, text } from './api-query-shared';
import { overviewQuery, activityQuery } from './api-queries-dashboard';
import { productsQuery } from './api-queries-catalogue';
import { inventoryQuery, inventoryAdjustmentsQuery, inventoryMovementsQuery, transfersQuery, transferStatusCounts, transferAvailabilityQuery } from './api-queries-inventory';
import { purchasesQuery } from './api-queries-purchases';
import { customersQuery, suppliersQuery } from './api-queries-parties';
import { ordersQuery } from './api-queries-orders';
import { paymentsQuery } from './api-queries-payments';
import { reportQuery, reportOptionsQuery } from './api-queries-reports';
export async function runApiQuery(operation: string, request: Request, user: SessionUser): Promise<unknown> {
  const url = new URL(request.url);
  switch (operation) {
    case 'me':
      return {
        id: user.id,
        name: user.name,
        email: user.email,
        username: user.username,
        phone: user.phone,
        image: user.image,
        role: { id: user.roleId, name: user.roleName, isAdministrator: user.isAdministrator },
        permissions: [...user.permissions],
        storeIds: user.storeIds,
        primaryStoreId: user.primaryStoreId,
        mustChangePassword: user.mustChangePassword,
        themePreference: user.themePreference,
      };
    case 'stores': {
      const context = await scopedStoreContext(user, url);
      return { stores: context.stores, activeStoreId: context.activeStoreId, isAllStores: context.isAllStores };
    }
    case 'overview':
      return overviewQuery(url, user);
    case 'activity':
      return activityQuery(url, user);
    case 'products':
      return productsQuery(url, user);
    case 'catalogue/options':
      requireAnyApiPermission(user, ['products.view', 'products.create', 'products.edit', 'orders.edit', 'catalog_settings.manage']);
      return getCatalogueOptions();
    case 'inventory':
      return inventoryQuery(url, user);
    case 'inventory/adjustments':
      return inventoryAdjustmentsQuery(url, user);
    case 'inventory/movements':
      return inventoryMovementsQuery(url, user);
    case 'transfers':
      return transfersQuery(url, user);
    case 'transfers/options': {
      requireApiPermission(user, 'transfers.view');
      const context = await scopedStoreContext(user, url);
      const accessible = new Set(context.stores.map((store) => store.id));
      const options = await transferStoreOptions();
      const storeIds = context.isAllStores ? options.map((store) => store.id) : [context.activeStoreId];
      return {
        stores: options.filter((store) => accessible.has(store.id)),
        statusCounts: await transferStatusCounts(storeIds),
      };
    }
    case 'transfers/availability':
      return transferAvailabilityQuery(url, user);
    case 'purchases':
      return purchasesQuery(url, user);
    case 'purchases/options': {
      requireApiPermission(user, 'purchases.create');
      const [filters, suppliers] = await Promise.all([
        purchasePickerFilters(),
        user.isAdministrator || user.permissions.has('suppliers.view') ? activeSupplierOptions() : Promise.resolve([]),
      ]);
      const context = await scopedStoreContext(user, url);
      return { ...filters, suppliers, stores: context.stores, activeStoreId: context.activeStoreId };
    }
    case 'customers':
      return customersQuery(url, user);
    case 'suppliers':
      return suppliersQuery(url, user);
    case 'suppliers/options':
      requireApiPermission(user, 'suppliers.view');
      return activeSupplierOptions();
    case 'orders':
      return ordersQuery(url, user);
    case 'orders/returns-context': {
      requireApiPermission(user, 'orders.view');
      const context = await getReturnContext(requiredText(url, 'orderId'), user);
      return context;
    }
    case 'orders/exchange-draft': {
      requireApiPermission(user, 'orders.create', 'exchanges.manage');
      const originalOrderId = requiredText(url, 'originalOrderId');
      const rawSelections = requiredText(url, 'selections');
      let selections: Array<{ orderLineId: string; quantity: number }>;
      try {
        const parsed = JSON.parse(rawSelections) as unknown;
        selections = z.array(z.object({ orderLineId: z.string().min(1), quantity: z.number().int().positive() })).max(100).parse(parsed);
      } catch (error) {
        if (error instanceof SyntaxError) throw new z.ZodError([{ code: 'custom', path: ['selections'], message: 'Expected JSON array.' }]);
        throw error;
      }
      return getExchangeDraft(user, originalOrderId, selections);
    }
    case 'returns': {
      requireApiPermission(user, 'returns.manage');
      const status = enumText(url, 'status', [
        'ALL', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST', 'CANCELLED',
      ] as const);
      return listReturns(user, { status, q: text(url, 'q') });
    }
    case 'payments':
      return paymentsQuery(url, user);
    case 'payments/summary':
      requireApiPermission(user, 'payments.view');
      return unsettledSummary();
    case 'reports/catalogue':
      requireApiPermission(user, 'reports.view');
      return { reports: REPORTS, categories: REPORT_CATEGORIES, rangePresets: REPORT_RANGE_PRESETS };
    case 'reports/run':
      return reportQuery(url, user);
    case 'reports/order-profit': {
      requireApiPermission(user, 'reports.profit');
      const orderId = requiredText(url, 'id');
      const order = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
      if (!order) throw new NotFoundError('Order');
      await requireStoreAccess(order.storeId, user);
      return orderProfitDetail(orderId);
    }
    case 'reports/options':
      return reportOptionsQuery(url, user);
    case 'reports/exports':
      requireApiPermission(user, 'reports.view');
      return listExports(user);
    case 'admin/users':
      requireApiPermission(user, 'users.manage');
      return Promise.all([listUsers(), listRoles(), listStores()]).then(([users, roles, stores]) => ({ users, roles, stores }));
    case 'admin/roles':
      requireApiPermission(user, 'roles.manage');
      return listRoles();
    case 'admin/employees':
      requireApiPermission(user, 'employees.manage');
      return Promise.all([listEmployees(), listUsers()]).then(([employees, users]) => ({ employees, users }));
    case 'settings/general':
      requireApiPermission(user, 'settings.manage');
      return getSettings();
    case 'settings/catalogue':
      requireApiPermission(user, 'catalog_settings.manage');
      return listCatalogueSettings();
    case 'settings/courier':
      requireApiPermission(user, 'settings.manage');
      return Promise.all([getCourierSettings(user), recentCourierEvents(), demoParcelsAwaitingEvent()]).then(([settings, events, demoParcels]) => ({ settings, events, demoParcels }));
    case 'payments/providers':
      requireApiPermission(user, 'payments.view');
      return paymentProviders();
    case 'notifications': {
      const limit = z.coerce.number().int().min(1).max(100).default(20).parse(url.searchParams.get('limit') ?? undefined);
      return listNotifications(user, limit);
    }
    default:
      throw new NotFoundError('API query');
  }
}
