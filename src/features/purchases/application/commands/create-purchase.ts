import 'server-only';
import { withTransaction } from '@/lib/db-utils';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements } from '@/features/inventory/application/movement.service';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { PurchaseInput } from '@/features/purchases/schemas/purchases.schema';

export async function createPurchase(user: SessionUser, input: PurchaseInput): Promise<{ id: string; code: string }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.create')) {
    throw new ForbiddenError('You need the "purchases.create" permission.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.create');
    if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to this purchase store.');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    const requestedLines = input.lines.filter((line) => line.quantity > 0);
    if (requestedLines.length === 0) throw new ValidationError('Add at least one quantity', { lines: ['Add at least one quantity'] });
    if (new Set(requestedLines.map((line) => line.stockItemId)).size !== requestedLines.length) {
      throw new ValidationError('The same item appears twice. Combine quantities into one line.', { lines: ['Duplicate item'] });
    }

    const stockItems = await tx.stockItem.findMany({
      where: { id: { in: requestedLines.map((line) => line.stockItemId) } },
      select: {
        id: true,
        sku: true,
        variantLabel: true,
        product: { select: { title: true } },
        variant: { select: { cost: true } },
      },
    });
    if (stockItems.length !== requestedLines.length) throw new ValidationError('One or more items no longer exist.');

    // The cost field defaults to the variant's current cost, for convenience only.
    const fallbackCost = (item: (typeof stockItems)[number]) => item.variant?.cost ?? null;

    const code = await nextDocumentNumber(tx, 'PURCHASE');
    const purchase = await tx.purchase.create({
      data: {
        code,
        status: 'PENDING',
        storeId: input.storeId,
        purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : new Date(),
        vendorId: input.vendorId ?? null,
        vendorName: input.vendorName,
        vendorContactPerson: input.vendorContactPerson,
        vendorPhone: input.vendorPhone,
        vendorEmail: input.vendorEmail,
        vendorAddress: input.vendorAddress,
        invoiceNo: input.invoiceNo,
        declaredTotal: input.declaredTotal ? dec(input.declaredTotal) : null,
        extraCharge: input.extraCharge ? dec(input.extraCharge) : null,
        note: input.note,
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: requestedLines.map((line, index) => {
            const item = stockItems.find((candidate) => candidate.id === line.stockItemId)!;
            return {
              stockItemId: line.stockItemId,
              orderedQuantity: line.quantity,
              unitCost: canViewCosts(user) && line.unitCost ? dec(line.unitCost) : fallbackCost(item),
              snapshotTitle: item.product.title,
              snapshotSku: item.sku,
              snapshotVariantLabel: item.variantLabel,
              position: index,
            };
          }),
        },
      },
      select: { id: true, code: true, lines: { select: { id: true, stockItemId: true, orderedQuantity: true } } },
    });

    await applyMovements(
      tx,
      purchase.lines.map((line) => ({
        stockItemId: line.stockItemId,
        sourceBucket: 'NULL' as const,
        destinationBucket: 'IN_AIR' as const,
        sourceStoreId: null,
        // The store that ordered the goods owns its In air (policy §3.2).
        destinationStoreId: input.storeId,
        quantity: line.orderedQuantity,
        type: 'PURCHASE_ORDER' as const,
        referenceType: 'PURCHASE' as const,
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        purchaseLineId: line.id,
        reason: 'Purchase ordered from vendor',
      })),
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );

    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_CREATED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: input.storeId,
      afterData: { lines: requestedLines.length, declaredTotal: input.declaredTotal },
    });
    return { id: purchase.id, code: purchase.code };
  });
}

export function canViewCosts(user: SessionUser): boolean {
  // Purchase costs use the same explicit permission as purchase detail/API reads.
  return user.isAdministrator || user.permissions.has('costs.view');
}
