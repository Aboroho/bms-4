import 'server-only';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { fromPrismaOrderLabelType, normalizeOrderLabelText, toPrismaOrderLabelType, type OrderLabelType } from '@/features/orders/application/queries/order-labels';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';


/** Manual labels are independent of lifecycle status and are scoped by store access. */
export async function addManualOrderLabel(
  user: SessionUser,
  input: { orderId: string; text: string; type: OrderLabelType },
): Promise<{ id: string; created: boolean }> {
  requireManualOrderLabelPermission(user);
  const labelText = normalizedLabelInput(input.text);
  return withTransaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, code: true, storeId: true } });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    const type = toPrismaOrderLabelType(input.type);
    const existing = await tx.orderLabel.findUnique({ where: { orderId_normalizedText: { orderId: order.id, normalizedText: labelText.normalizedText } } });
    if (existing) {
      if (existing.type !== type) throw new ConflictError('A label with this text already exists with a different type.');
      return { id: existing.id, created: false };
    }
    const created = await tx.orderLabel.create({
      data: {
        orderId: order.id,
        ...labelText,
        type,
        source: 'MANUAL',
        createdById: user.id,
        createdByName: user.name,
      },
      select: { id: true, text: true, normalizedText: true, type: true, source: true },
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_LABEL_ADDED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      afterData: { label: { id: created.id, text: created.text, type: fromPrismaOrderLabelType(created.type), source: created.source } },
    });
    return { id: created.id, created: true };
  });
}

/** Manual deletion is limited to manually-created labels; system labels are reconciled by their owning rule. */
export async function removeManualOrderLabel(
  user: SessionUser,
  input: { orderId: string; labelId: string },
): Promise<void> {
  requireManualOrderLabelPermission(user);
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, code: true, storeId: true } });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    const label = await tx.orderLabel.findUnique({ where: { id: input.labelId } });
    if (!label || label.orderId !== order.id) throw new NotFoundError('Order label');
    if (label.source !== 'MANUAL') throw new ForbiddenError('System-generated labels cannot be removed manually.');
    await tx.orderLabel.delete({ where: { id: label.id } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_LABEL_REMOVED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { label: { id: label.id, text: label.text, type: fromPrismaOrderLabelType(label.type), source: label.source } },
    });
  });
}

/** Idempotent hook for automation: system labels can be safely reconciled by normalized text. */
export async function upsertSystemOrderLabel(
  tx: Tx,
  input: { orderId: string; text: string; type: OrderLabelType },
): Promise<{ id: string }> {
  const labelText = normalizedLabelInput(input.text);
  const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, code: true, storeId: true } });
  if (!order) throw new NotFoundError('Order');
  const type = toPrismaOrderLabelType(input.type);
  const existing = await tx.orderLabel.findUnique({ where: { orderId_normalizedText: { orderId: order.id, normalizedText: labelText.normalizedText } } });
  const label = existing
    ? await tx.orderLabel.update({
        where: { id: existing.id },
        data: { ...labelText, type, source: 'SYSTEM', createdById: null, createdByName: null },
        select: { id: true, text: true, type: true, source: true },
      })
    : await tx.orderLabel.create({
        data: { orderId: order.id, ...labelText, type, source: 'SYSTEM' },
        select: { id: true, text: true, type: true, source: true },
      });
  if (!existing || existing.text !== label.text || existing.type !== label.type || existing.source !== label.source) {
    await recordActivity(tx, null, {
      module: 'orders',
      action: existing ? 'SYSTEM_ORDER_LABEL_UPDATED' : 'SYSTEM_ORDER_LABEL_ADDED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: existing ? { label: { id: existing.id, text: existing.text, type: fromPrismaOrderLabelType(existing.type), source: existing.source } } : undefined,
      afterData: { label: { id: label.id, text: label.text, type: fromPrismaOrderLabelType(label.type), source: label.source } },
    });
  }
  return { id: label.id };
}

/** Remove a system annotation only from the system rule that owns it. */
export async function removeSystemOrderLabel(tx: Tx, input: { orderId: string; text: string }): Promise<void> {
  const { normalizedText } = normalizedLabelInput(input.text);
  const label = await tx.orderLabel.findUnique({ where: { orderId_normalizedText: { orderId: input.orderId, normalizedText } } });
  if (!label || label.source !== 'SYSTEM') return;
  const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, code: true, storeId: true } });
  if (!order) throw new NotFoundError('Order');
  await tx.orderLabel.delete({ where: { id: label.id } });
  await recordActivity(tx, null, {
    module: 'orders',
    action: 'SYSTEM_ORDER_LABEL_REMOVED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    beforeData: { label: { id: label.id, text: label.text, type: fromPrismaOrderLabelType(label.type), source: label.source } },
  });
}

/**
 * The single system label an operator may dismiss by hand.
 *
 * It is raised automatically when another permitted store can cover a
 * selected-store shortage, and it is removed through this command only — the
 * generic manual-label removal still refuses every system label, so no other
 * system annotation becomes deletable by accident. Removing it changes no
 * status and moves no stock: the order stays On hold until staff run the
 * normal workflow.
 */
export const STORE_TRANSFER_REQUESTED_LABEL = 'Store transfer requested';

export async function removeStoreTransferRequestedLabel(
  user: SessionUser,
  input: { orderId: string },
): Promise<{ removed: boolean }> {
  requireManualOrderLabelPermission(user);
  return withTransaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, code: true, storeId: true } });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    const existing = await tx.orderLabel.findUnique({
      where: {
        orderId_normalizedText: { orderId: order.id, normalizedText: normalizeOrderLabelText(STORE_TRANSFER_REQUESTED_LABEL) },
      },
    });
    // Idempotent: absent, already removed, or a manual label that merely reads
    // the same all mean "nothing to do" rather than an error.
    if (!existing || existing.source !== 'SYSTEM') return { removed: false };
    await removeSystemOrderLabel(tx, { orderId: order.id, text: STORE_TRANSFER_REQUESTED_LABEL });
    return { removed: true };
  });
}

function requireManualOrderLabelPermission(user: SessionUser): void {
  if (!user.isSuperAdmin && !can(user, 'orders.labels.manage')) {
    throw new ForbiddenError('You need the "orders.labels.manage" permission to manage manual order labels.');
  }
}

function normalizedLabelInput(text: string): { text: string; normalizedText: string } {
  const normalizedText = normalizeOrderLabelText(text);
  if (!normalizedText) throw new ValidationError('Enter a label.');
  if (normalizedText.length > 100) throw new ValidationError('Labels are limited to 100 characters.');
  return { text: text.trim().replace(/\s+/g, ' '), normalizedText };
}
