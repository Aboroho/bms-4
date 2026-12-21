import 'server-only';

import type { Tx } from '@/lib/db';
import { NotFoundError, VersionConflictError } from '@/lib/errors';

/**
 * Shared prelude of the focused editors.
 *
 * A quick action changes one concern of a product, so it does not take the whole
 * payload — but it still participates in optimistic concurrency. When the caller
 * sends the version it saw, a stale editor is rejected instead of silently
 * reverting someone else's change.
 */
export async function loadProductForQuickEdit(
  tx: Tx,
  productId: string,
  expectedVersion?: number,
): Promise<{
  id: string;
  version: number;
  title: string;
  baseSku: string;
  productType: 'REGULAR' | 'VARIANT';
  sellingPrice: import('@prisma/client').Prisma.Decimal;
  discountPrice: import('@prisma/client').Prisma.Decimal | null;
}> {
  const product = await tx.product.findUnique({
    where: { id: productId },
    select: { id: true, version: true, title: true, baseSku: true, productType: true, sellingPrice: true, discountPrice: true },
  });
  if (!product) throw new NotFoundError('Product');
  if (expectedVersion !== undefined && product.version !== expectedVersion) throw new VersionConflictError('product');
  return product;
}

/** Any quick edit is a write to the product, so the form's version must move on. */
export async function bumpProductVersion(tx: Tx, productId: string): Promise<void> {
  await tx.product.update({ where: { id: productId }, data: { version: { increment: 1 } } });
}
