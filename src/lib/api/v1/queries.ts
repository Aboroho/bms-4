import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';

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
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { REPORT_FAMILY_KEYS } from '@/lib/permissions';
import { enumText, requiredText, scopedStoreContext, text } from './api-query-shared';
import { overviewQuery, activityQuery } from './api-queries-dashboard';
import { productsQuery } from './api-queries-catalogue';
import { inventoryQuery, inventoryAdjustmentsQuery, inventoryMovementsQuery, transfersQuery, transferStatusCounts, transferAvailabilityQuery } from './api-queries-inventory';
import { purchasesQuery } from './api-queries-purchases';
import { customersQuery, suppliersQuery } from './api-queries-parties';
import { ordersQuery } from './api-queries-orders';
import { paymentsQuery } from './api-queries-payments';
import { reportQuery, reportOptionsQuery } from './api-queries-reports';
import { can, requireStorePermission } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { requireStoreAccess } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';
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
        role: { id: user.globalRoleId, name: user.globalRoleName, isAdministrator: user.isSuperAdmin },
        permissions: [...new Set([...user.globalPermissions, ...user.storeRoles.flatMap((entry) => [...entry.permissions])])],
        storeIds: assignedStoreIds(user),
        activeStoreId: user.activeStoreId,
        storeRoles: user.storeRoles.map((entry) => ({ storeId: entry.storeId, roleId: entry.roleId, roleName: entry.roleName })),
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
      requireAnyApiPermission(user, ['products.view', 'products.create', 'products.content.edit', 'orders.edit', 'catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage']);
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
        user.isSuperAdmin || can(user, 'suppliers.view') ? activeSupplierOptions() : Promise.resolve([]),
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
      requireApiPermission(user, 'orders.create', 'exchanges.view', 'exchanges.create');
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
      requireApiPermission(user, 'returns.view');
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
      requireAnyApiPermission(user, [...REPORT_FAMILY_KEYS, 'reports.export']);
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
      requireAnyApiPermission(user, [...REPORT_FAMILY_KEYS, 'reports.export']);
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
      requireApiPermission(user, 'business.settings.view');
      return getSettings();
    case 'settings/catalogue':
      requireAnyApiPermission(user, ['catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage']);
      return listCatalogueSettings();
    case 'settings/courier': {
      requireApiPermission(user, 'courier.settings.view');
      const storeId = user.activeStoreId ?? assignedStoreIds(user)[0] ?? null;
      if (!storeId) throw new ForbiddenError('No store is selected.');
      requireStorePermission(user, storeId, 'courier.settings.view');
      return Promise.all([getCourierSettings(user, storeId), recentCourierEvents(), demoParcelsAwaitingEvent()]).then(([settings, events, demoParcels]) => ({ settings, events, demoParcels }));
    }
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
