import 'server-only';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec, sum } from '@/lib/money';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';


export async function deleteCancelledOrder(
  user: SessionUser,
  input: { orderId: string; reason: string },
): Promise<{ originalOrderId: string | null }> {
  return withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        status: true,
        isExchange: true,
        originalOrderId: true,
        customerId: true,
        customerName: true,
        collectable: { select: { amount: true } },
        collections: { select: { amount: true } },
        consignment: { select: { id: true } },
        exchangeLinksAsNew: { select: { id: true, status: true } },
        _count: { select: { refunds: true, returnEntries: true, paymentAssociations: true, exchangeLinks: true, collections: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to this order’s store.');
    if (order.status !== 'CANCELLED') throw new DomainError('Only a cancelled order can be deleted. Cancel it first.', 'NOT_CANCELLED');
    if (order.isExchange && !user.isSuperAdmin) {
      throw new ForbiddenError('Only an administrator can delete a cancelled exchange order.');
    }
    const collected = sum(order.collections.map((collection) => collection.amount));
    if (collected.greaterThan(0) || order._count.refunds > 0 || order._count.paymentAssociations > 0) {
      throw new DomainError('This order has payments or refunds recorded, so it cannot be deleted. Keep it cancelled instead.', 'HAS_MONEY');
    }
    if (
      order._count.returnEntries > 0 ||
      order._count.exchangeLinks > 0 ||
      order.exchangeLinksAsNew.some((link) => link.status !== 'CANCELLED')
    ) {
      throw new DomainError('This order has return or active exchange records, so it cannot be deleted. Keep it cancelled instead.', 'HAS_RETURNS');
    }
    if (order.consignment) {
      throw new DomainError('This order has a courier consignment, so it cannot be deleted. Keep it cancelled instead.', 'HAS_CONSIGNMENT');
    }

    // Inventory movements are an irreversible ledger. A hard delete would
    // cascade the order lines they reference and either erase evidence or fail
    // the typed-line FK, so only cancelled orders with no posted movements are
    // eligible for permanent removal.
    const orderLineIds = await tx.orderLine.findMany({ where: { orderId: order.id }, select: { id: true } });
    const movementCount = await tx.inventoryMovement.count({ where: { orderLineId: { in: orderLineIds.map((line) => line.id) } } });
    if (movementCount > 0) {
      throw new DomainError(
        'This order has immutable inventory ledger history, so it cannot be deleted. Keep it cancelled instead.',
        'HAS_INVENTORY_HISTORY',
      );
    }

    // Keep the cancellation link on the original order as audit history, but
    // release its optional replacement-order FK before removing this document.
    if (order.isExchange && order.exchangeLinksAsNew.length > 0) {
      await tx.exchangeLink.updateMany({
        where: { exchangeOrderId: order.id, status: 'CANCELLED' },
        data: { exchangeOrderId: null },
      });
    }
    await tx.order.delete({ where: { id: order.id } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_DELETED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason,
      beforeData: { code: order.code, customer: order.customerName, customerId: order.customerId, collectable: (order.collectable?.amount ?? dec(0)).toString() },
    });
    return { originalOrderId: order.isExchange ? order.originalOrderId : null };
  });
}
