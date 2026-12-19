import 'server-only';
import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import { requiresCostVisibility } from '../../domain/policies/cost-visibility.policy';

/**
 * Manually sets the current unit cost of a variant (§6).
 *
 * Cost is a single mutable value on the variant — there is no cost ledger and no
 * history table any more. Orders snapshot the cost on the line when they are
 * created, so changing it here never re-prices old paperwork.
 */
export async function setVariantCost(
  user: SessionUser,
  input: { productId: string; variantId?: string | null; stockItemId?: string | null; cost: string | null; reason: string },
): Promise<void> {
  if (!requiresCostVisibility(user)) throw new DomainError('You do not have permission to change the unit cost.', 'FORBIDDEN');
  if (input.reason.trim().length < 5) throw new ValidationError('Explain why the cost is changing.', { reason: ['At least 5 characters'] });
  await withTransaction(async (tx) => {
    const stockItem = await tx.stockItem.findFirst({
      where: {
        productId: input.productId,
        ...(input.stockItemId ? { id: input.stockItemId } : {}),
        ...(input.variantId ? { variantId: input.variantId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, variantId: true, variant: { select: { id: true, label: true, cost: true } } },
    });
    if (!stockItem) throw new NotFoundError('Stock item');
    if (!stockItem.variantId || !stockItem.variant) {
      throw new DomainError('Only a variant carries a unit cost. Convert this product to a variant product first.', 'NO_VARIANT');
    }
    const previous = stockItem.variant.cost;
    const next = input.cost === null || input.cost === '' ? null : new Prisma.Decimal(input.cost);
    if ((previous === null) !== (next === null) || (previous !== null && next !== null && !previous.equals(next))) {
      await tx.productVariant.update({ where: { id: stockItem.variantId }, data: { cost: next } });
    }
    await recordActivity(tx, user, {
      module: 'products',
      action: 'UNIT_COST_CHANGED',
      entityType: 'ProductVariant',
      entityId: stockItem.variantId,
      entityRef: input.productId,
      beforeData: { cost: previous?.toString() ?? null, variant: stockItem.variant.label },
      afterData: { cost: next?.toString() ?? null },
      reason: input.reason,
    });
  });
}
