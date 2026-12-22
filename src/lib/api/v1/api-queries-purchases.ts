import 'server-only';


import { PURCHASE_STATUS_FILTERS } from '@/features/purchases/shared';
import { listPurchases, getPurchaseDetail } from '@/features/purchases/server';
import { requireApiPermission } from '@/lib/api/http';
import { canViewCosts, enumText, pageParams, redactPurchaseCosts, scopedStoreContext, stripFields, text } from './api-query-shared';
import { type SessionUser } from '@/lib/auth/session';
export async function purchasesQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'purchases.view');
  const id = text(url, 'id');
  if (id) {
    const purchase = await getPurchaseDetail(id, user);
    return canViewCosts(user) ? purchase : redactPurchaseCosts(purchase);
  }
  const context = await scopedStoreContext(user, url);
  const paging = pageParams(url, 20);
  const result = await listPurchases({
    q: text(url, 'q'),
    status: enumText(url, 'status', ['ALL', ...PURCHASE_STATUS_FILTERS] as const) as never,
    vendorId: text(url, 'vendorId'),
    storeId: context.isAllStores ? null : context.activeStoreId,
    ...paging,
  });
  return {
    ...result,
    rows: canViewCosts(user)
      ? result.rows
      : result.rows.map((row) => stripFields(row as unknown as Record<string, unknown>, ['declaredTotal', 'extraCharge'])),
    ...paging,
  };
}
