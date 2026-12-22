import 'server-only';

import { z } from 'zod';

import { STATUS_ORDER } from '@/features/orders/shared';
import { ForbiddenError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';
export const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export function pageParams(url: URL, defaultSize = 25) {
  return pageSchema.parse({
    page: url.searchParams.get('page') ?? undefined,
    pageSize: url.searchParams.get('pageSize') ?? defaultSize,
  });
}

export function text(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)?.trim();
  return value ? value : undefined;
}

export function enumText<const Values extends readonly string[]>(
  url: URL,
  key: string,
  values: Values,
  options: { any?: boolean } = {},
): Values[number] | undefined {
  const value = text(url, key);
  if (!value || (options.any && value.toLowerCase() === 'any')) return undefined;
  if (!values.includes(value)) {
    throw new z.ZodError([{ code: 'custom', path: [key], message: `Unsupported ${key}: ${value}` }]);
  }
  return value as Values[number];
}

export function dateText(url: URL, key: string): string | undefined {
  const value = text(url, key);
  if (!value) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new z.ZodError([{ code: 'custom', path: [key], message: `Use a valid YYYY-MM-DD date for ${key}.` }]);
  }
  return value;
}

export const COURIER_STATUSES = ['NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN'] as const;
export const SETTLEMENT_STATUSES = ['NOT_APPLICABLE', 'UNSETTLED', 'IN_PAYMENT', 'SETTLED'] as const;
export const ORDER_CHANNELS = ['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE'] as const;
export const ORDER_FLAGS = ['courier_sync', 'courier_conflict', 'exchange_not_received', 'return_pending', 'delivery_attention'] as const;
export const TRANSFER_STATUSES = ['POSTED', 'REVERSED'] as const;
export const CUSTOMER_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
export const PAYMENT_STATUSES = ['UNPAID', 'UNVERIFIED', 'PAID', 'PARTIAL', 'CANCELLED_PAYMENT'] as const;

export function requiredText(url: URL, key: string): string {
  const value = text(url, key);
  if (!value) throw new z.ZodError([{ code: 'custom', path: [key], message: `${key} is required` }]);
  return value;
}

export function listParam(url: URL, key: string): string[] {
  return url.searchParams.getAll(key).flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
}

/**
 * Uses the existing store switcher for cookie clients; an explicit query
 * selector can only narrow that scope and is checked against the assigned
 * stores. Non-admin users can never widen their scope to "all".
 */
export async function scopedStoreContext(user: SessionUser, url: URL, key: 'store' | 'storeId' = 'storeId') {
  const base = await getStoreContext();
  const requested = url.searchParams.get(key);
  if (requested === 'all') {
    if (!user.isSuperAdmin) throw new ForbiddenError('Only an administrator can view all stores.');
    return { ...base, activeStoreId: 'all', isAllStores: true };
  }
  if (requested) {
    const allowed = base.stores.some((store) => store.id === requested);
    if (!allowed) throw new ForbiddenError('You do not have access to that store.');
    return { ...base, activeStoreId: requested, isAllStores: false };
  }
  if (!base.isAllStores && !base.activeStoreId) throw new ForbiddenError('No active store is assigned to this account.');
  return base;
}

export function canViewCosts(user: SessionUser): boolean {
  return user.isSuperAdmin || can(user, 'costs.view');
}

export function canViewOrderHistory(user: SessionUser): boolean {
  return user.isSuperAdmin || can(user, 'orders.view');
}

export function stripFields(value: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const result = { ...value };
  for (const field of fields) delete result[field];
  return result;
}

export function redactPurchaseCosts(purchase: unknown): unknown {
  if (!purchase || typeof purchase !== 'object') return purchase;
  const record = purchase as Record<string, unknown>;
  const result = stripFields(record, ['declaredTotal', 'extraCharge']);
  if (Array.isArray(record.lines)) {
    result.lines = record.lines.map((line: unknown) => {
      if (!line || typeof line !== 'object') return line;
      const lineRecord = line as Record<string, unknown>;
      const cleanLine = stripFields(lineRecord, ['unitCost', 'plannedUnitCost']);
      const stockItem = lineRecord.stockItem;
      if (stockItem && typeof stockItem === 'object') {
        const stockRecord = stockItem as Record<string, unknown>;
        // Current cost lives on the stock item now, so the redaction has to
        // reach that field as well as the legacy cost columns.
        const cleanStock = stripFields(stockRecord, ['currentCost']);
        if (stockRecord.variant && typeof stockRecord.variant === 'object') {
          cleanStock.variant = stripFields(stockRecord.variant as Record<string, unknown>, ['cost', 'purchaseCost']);
        }
        if (stockRecord.product && typeof stockRecord.product === 'object') {
          cleanStock.product = stripFields(stockRecord.product as Record<string, unknown>, ['cost', 'purchaseCost']);
        }
        cleanLine.stockItem = cleanStock;
      }
      return cleanLine;
    });
  }
  if (Array.isArray(record.receipts)) {
    result.receipts = record.receipts.map((receipt: unknown) => {
      if (!receipt || typeof receipt !== 'object') return receipt;
      const receiptRecord = receipt as Record<string, unknown>;
      return {
        ...receiptRecord,
        ...(Array.isArray(receiptRecord.lines)
          ? {
              lines: receiptRecord.lines.map((line: unknown) =>
                line && typeof line === 'object'
                  ? stripFields(line as Record<string, unknown>, ['unitCost', 'actualUnitCost', 'lineTotal'])
                  : line,
              ),
            }
          : {}),
      };
    });
  }
  return result;
}

export const COST_AUDIT_FIELDS = new Set([
  'cost',
  'currentcost',
  'purchasecost',
  'previouscost',
  'newcost',
  'plannedunitcost',
  'actualunitcost',
  'averagecost',
  'unitcost',
  'productcostsnapshot',
  'productcost',
  'stockvalue',
  'inventoryvalue',
  'declaredtotal',
  'extracharge',
]);

export function redactAuditData(value: unknown, activityModule: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactAuditData(entry, activityModule));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => {
        const normalized = key.toLowerCase();
        return !COST_AUDIT_FIELDS.has(normalized) && !(activityModule === 'purchases' && normalized === 'linetotal');
      })
      .map(([key, entry]) => [key, redactAuditData(entry, activityModule)]),
  );
}

export function redactAuditRow<T extends { module: string; beforeData: unknown; afterData: unknown }>(row: T): T {
  return {
    ...row,
    beforeData: redactAuditData(row.beforeData, row.module),
    afterData: redactAuditData(row.afterData, row.module),
  };
}

export function orderStatuses(url: URL): string[] {
  const statuses = listParam(url, 'status');
  for (const status of statuses) {
    if (status !== 'ALL' && !STATUS_ORDER.includes(status as (typeof STATUS_ORDER)[number])) {
      throw new z.ZodError([{ code: 'custom', path: ['status'], message: `Unsupported order status: ${status}` }]);
    }
  }
  return statuses.filter((status) => status !== 'ALL');
}
