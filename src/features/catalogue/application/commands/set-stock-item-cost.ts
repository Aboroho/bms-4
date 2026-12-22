import 'server-only';
import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';

import { canEditCosts } from '../../domain/policies/cost-visibility.policy';
import { sameMoney } from '../pricing-sync';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Sets the current unit cost of one sellable item.
 *
 * Cost lives on `StockItem` — the row that actually represents the thing you buy
 * and sell. A regular product has exactly one such row (its implicit default
 * variant), a variant product has one per variant, and both are managed here.
 *
 * These are deliberately *not* events:
 *   • no inventory movement is written (a cost change moves no stock);
 *   • purchase receipts and order lines keep the cost they snapshotted;
 *   • the only trace is the activity entry, which carries before/after and why.
 */
export async function setStockItemCost(
  user: SessionUser,
  input: { productId: string; stockItemId?: string | null; variantId?: string | null; cost: string | null; reason: string },
): Promise<{ stockItemId: string }> {
  if (!canEditCosts(user)) throw new DomainError('You do not have permission to change the unit cost.', 'FORBIDDEN');
  if (input.reason.trim().length < 5) throw new ValidationError('Explain why the cost is changing.', { reason: ['At least 5 characters'] });

  const stockItemId = await withTransaction(async (tx) => {
    const stockItem = await tx.stockItem.findFirst({
      where: {
        productId: input.productId,
        ...(input.stockItemId ? { id: input.stockItemId } : {}),
        ...(input.variantId ? { variantId: input.variantId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        sku: true,
        variantLabel: true,
        currentCost: true,
        variant: { select: { id: true, label: true } },
      },
    });
    if (!stockItem) throw new NotFoundError('Stock item');

    const next = input.cost === null || input.cost === '' ? null : new Prisma.Decimal(input.cost);
    const previous = stockItem.currentCost;
    if (!sameMoney(previous, next)) {
      await tx.stockItem.update({ where: { id: stockItem.id }, data: { currentCost: next } });
    }
    await recordActivity(tx, user, {
      module: 'products',
      action: 'UNIT_COST_CHANGED',
      entityType: 'StockItem',
      entityId: stockItem.id,
      entityRef: stockItem.sku,
      beforeData: { cost: previous?.toString() ?? null },
      afterData: { cost: next?.toString() ?? null, variant: stockItem.variant?.label ?? null },
      reason: input.reason,
    });
    return stockItem.id;
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { stockItemId };
}
