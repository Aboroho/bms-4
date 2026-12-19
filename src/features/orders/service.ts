import 'server-only';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { CourierStatus, OrderLineStatus, OrderStatus } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { resolveNotificationTx } from '@/lib/notifications';
import { dec, money } from '@/lib/money';
import { businessDateKey, endOfBusinessDay, parseBusinessDate } from '@/lib/dates';
import { isCalendarDate, isFutureBusinessDate, synchronizeHoldUntilNote } from '@/features/orders/domain/hold-until';
import { fromPrismaOrderLabelType, normalizeOrderLabelText, toPrismaOrderLabelType, type OrderLabelType } from '@/features/orders/application/queries/order-labels';
import { normalizePhone } from '@/lib/validation/phone';
import { canonicalDistrict } from '@/lib/geo/bd-locations';
import { applyMovements, getAvailability } from '@/features/inventory/application/movement.service';
import type { MovementInput } from '@/features/inventory/domain/types';
import { priceOrder } from '@/features/orders/domain/pricing';
import {
  canTransitionOrder,
  deriveOrderStatus,
  IN_FLIGHT_LINE_STATUSES,
  MANUAL_ORDER_STATUSES,
  POST_DISPATCH_ORDER_STATUSES,
  PRE_DISPATCH_ORDER_STATUSES,
  lineStatusForOrderTarget,
  lineStatusHoldsReservation,
  ORDER_STATUS_LABELS,
  permissionForLineTransition,
} from '@/features/orders/domain/status';
import { applyLineTransitions, rederiveOrderStatus as rederiveOrderStatusTx, splitLineTx } from '@/features/orders/application/commands/order-lines';
import { recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { canResolveDeliveryAttention } from '@/features/orders/domain/permissions';
import { hasOrderStatusOverride } from '@/lib/permissions';
import type { CreateOrderInput, UpdateOrderInput } from '@/features/orders/schemas/orders.schema';
import { normalizeDeliveryLocation } from '@/features/orders/schemas/orders.schema';
import { enqueueEcommerceTrackingEvent } from '@/features/ecommerce/infrastructure/tracking';
import { getCachedOrderIdByCode, getOrderDetailAggregate, loadOrderActivityLogs } from '@/features/orders/infrastructure/cache/order-cache';

/**
 * Order lifecycle service (policy §7–§9).
 *
 * The header status is normally **derived** from the quantity in each line
 * status. Ready Parcel is the one system-owned order-header exception: it records
 * `PACKAGED` after physically removing the selected units from racks. Other order
 * workflows move line quantities through `applyLineTransitions`, then re-derive
 * the header. Stock lives in the business buckets and only the movement service
 * writes it.
 */

const ORDER_LIST_SELECT = {
  id: true,
  code: true,
  channel: true,
  status: true,
  courierStatus: true,
  settlementStatus: true,
  customerName: true,
  customerPhone: true,
  customerAltPhone: true,
  customerCollectable: true,
  collectedAmount: true,
  createdByName: true,
  orderDate: true,
  holdUntil: true,
  createdAt: true,
  labels: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, text: true, type: true, source: true, createdByName: true, createdAt: true },
  },
  dispatchedAt: true,
  isExchange: true,
  originalOrderId: true,
  attentionNeeded: true,
  courierSyncStatus: true,
  consignment: { select: { consignmentId: true, trackingCode: true, provider: true, submittedAt: true, cancelledAt: true } },
  deliveryAddress: true,
  deliveryDistrict: true,
  deliveryUpazila: true,
  refunds: { select: { id: true } },
  store: { select: { id: true, name: true } },
  lines: {
    select: {
      id: true,
      stockItemId: true,
      sku: true,
      productTitle: true,
      variantLabel: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      status: true,
      returnedQuantity: true,
      exchangedQuantity: true,
      stockItem: { select: { imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
  exchangeLinks: { where: { status: { not: 'CANCELLED' } }, select: { id: true, quantity: true, status: true, exchangeOrderId: true } },
  exchangeLinksAsNew: { where: { status: { not: 'CANCELLED' } }, select: { id: true, quantity: true, status: true } },
  statusHistory: { orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, fromStatus: true, toStatus: true, scope: true, createdAt: true, actorName: true } },
  deliveries: { orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, event: true, detail: true, createdAt: true, actorName: true } },
} satisfies Prisma.OrderSelect;

export type OrderListRow = Prisma.OrderGetPayload<{ select: typeof ORDER_LIST_SELECT }> & {
  preOrderAvailability: 'AVAILABLE' | 'UNAVAILABLE' | null;
};

const PRE_DISPATCH_LINE: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED'];
const STAFF_EDITABLE_ORDER: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'];

export function assertOrderNotCancelledExchange(order: { isExchange: boolean; status: OrderStatus }): void {
  if (order.isExchange && order.status === 'CANCELLED') {
    throw new DomainError('Cancelled exchange orders are view-only and cannot be changed.', 'EXCHANGE_CANCELLED_READ_ONLY');
  }
}

/** Order-level targets reachable through an ordinary workflow action (§8.3). */
/* Manual statuses are the only ones staff may pick; both lists come from the
 * shared rules module so the pickers, the bulk bar and this guard cannot drift. */
export const ORDER_WORKFLOW_TARGETS: OrderStatus[] = MANUAL_ORDER_STATUSES;

function requireChannelDetails(input: { channel: string; customerName: string; customerPhone: string; deliveryAddress: string; deliveryDistrict: string }) {
  if (input.channel === 'IN_STORE') return;
  const missing: Record<string, string[]> = {};
  if (input.customerName.trim().length < 2) missing.customerName = ['Enter the customer name'];
  if (!input.customerPhone.trim()) missing.customerPhone = ['Enter the mobile number'];
  if (input.deliveryAddress.trim().length < 3) missing.deliveryAddress = ['Enter the delivery address'];
  if (input.deliveryDistrict.trim().length < 2) missing.deliveryDistrict = ['Choose the district'];
  if (Object.keys(missing).length > 0) throw new ValidationError('Add the customer and delivery details for this channel.', missing);
}

/** Parse a date-only hold request in the business timezone, retaining an unchanged date after it expires. */
function resolveHoldUntil(value: string | null | undefined, existing: Date | null = null): Date | null {
  if (value === undefined) return existing;
  if (value === null) return null;
  const dateKey = value.trim();
  if (!dateKey) return null;
  if (existing && businessDateKey(existing) === dateKey) return existing;
  if (!isFutureBusinessDate(dateKey)) {
    throw new ValidationError('Hold until must be a valid date later than today.', { holdUntil: ['Choose a date after today.'] });
  }
  return parseBusinessDate(dateKey);
}

function holdUntilKey(value: Date | null): string | null {
  return value ? businessDateKey(value) : null;
}

function holdUntilNote(note: string | null | undefined, dateKey: string | null): string | null {
  const result = synchronizeHoldUntilNote(note, dateKey);
  if (result && result.length > 1000) {
    throw new ValidationError('The internal note is too long after adding the Hold until note.', { internalNote: ['Keep the internal note under 1000 characters.'] });
  }
  return result;
}

async function writeStatusHistory(
  tx: Tx,
  params: {
    orderId: string;
    from: string | null;
    to: string;
    scope: string;
    reason?: string | null;
    user: SessionUser | null;
    isSystem?: boolean;
    orderLineId?: string | null;
    quantity?: number | null;
  },
) {
  await tx.orderStatusHistory.create({
    data: {
      orderId: params.orderId,
      fromStatus: params.from,
      toStatus: params.to,
      scope: params.scope,
      orderLineId: params.orderLineId ?? null,
      quantity: params.quantity ?? null,
      reason: params.reason ?? null,
      actorId: params.user?.id ?? null,
      actorName: params.user?.name ?? 'System',
      isSystem: params.isSystem ?? false,
    },
  });
}

/**
 * Keeps a linked customer's default address in step with the order taken
 * against it. Corrections to the same address line update it in place; a
 * genuinely different drop point becomes the new default and the old one keeps
 * the history of deliveries that went there.
 */
async function syncCustomerAddress(
  tx: Prisma.TransactionClient,
  customerId: string,
  input: { deliveryAddress: string; deliveryDistrict: string; deliveryUpazila?: string | null },
) {
  const line = input.deliveryAddress.trim();
  const district = canonicalDistrict(input.deliveryDistrict);
  const upazila = input.deliveryUpazila?.trim() || null;
  if (!line || !district) return;

  const current = await tx.customerAddress.findFirst({
    where: { customerId },
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
  });
  const sameLine = current?.addressLine.trim() === line;
  if (current && sameLine && (current.district ?? '') === district && (current.upazila ?? null) === upazila) return;
  if (current && sameLine) {
    await tx.customerAddress.update({ where: { id: current.id }, data: { district, upazila } });
    return;
  }
  await tx.customerAddress.updateMany({ where: { customerId, isDefault: true }, data: { isDefault: false } });
  await tx.customerAddress.create({ data: { customerId, addressLine: line, district, upazila, isDefault: true } });
}

/* -------------------------------------------------------------------------- */
/* Create                                                                      */
/* -------------------------------------------------------------------------- */

export type EcommerceOrderCreateContext = {
  /** Derived from the authenticated Ecommerce API credential; never from the request body. */
  siteId: string;
  customerAccountId?: string | null;
  requestHash?: string | null;
  externalOrderId?: string | null;
  isTest?: boolean;
  paymentMethod?: 'COD' | 'BKASH';
  paymentStatus?: 'UNPAID' | 'PENDING';
};

export async function createOrder(
  user: SessionUser,
  rawInput: CreateOrderInput,
  transaction?: Tx,
  ecommerce?: EcommerceOrderCreateContext,
): Promise<{ id: string; code: string }> {
  if (rawInput.channel === 'WEBSITE' && !ecommerce) {
    throw new ValidationError('Website orders must be created through an authenticated Ecommerce site.');
  }
  if (ecommerce && rawInput.channel !== 'WEBSITE') {
    throw new ValidationError('Ecommerce orders must use the Website channel.');
  }
  requireChannelDetails(rawInput);
  const input = normalizeDeliveryLocation(rawInput);
  const create = async (tx: Tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'order.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    if (new Set(input.lines.map((line) => line.stockItemId)).size !== input.lines.length) {
      throw new ValidationError('The same item appears twice. Combine quantities into one line.', { lines: ['Duplicate item'] });
    }

    const stockItems = await tx.stockItem.findMany({
      where: { id: { in: input.lines.map((line) => line.stockItemId) }, isActive: true },
      select: {
        id: true,
        sku: true,
        title: true,
        variantLabel: true,
        listPrice: true,
        sellingPrice: true,
        discountPrice: true,
        imageUrl: true,
        productId: true,
        product: { select: { title: true, productType: true } },
        variant: { select: { cost: true, attributes: { select: { attributeValue: { select: { value: true } } } } } },
      },
    });
    if (stockItems.length !== input.lines.length) throw new ValidationError('One or more items are no longer available.');

    const totals = priceOrder(input);
    const code = await nextDocumentNumber(tx, 'ORDER');
    const phone = normalizePhone(input.customerPhone) ?? input.customerPhone;

    let customerId = input.customerId ?? null;
    if (customerId) {
      const existing = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } });
      if (!existing) customerId = null;
      else await syncCustomerAddress(tx, customerId, input);
    }
    if (!customerId && input.saveCustomer && input.customerPhone) {
      const existingProfile = await tx.customer.findFirst({ where: { primaryPhone: phone }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      if (existingProfile) {
        customerId = existingProfile.id;
        await syncCustomerAddress(tx, existingProfile.id, input);
      }
    }
    if (!customerId && input.saveCustomer && input.customerPhone) {
      const customerCode = await nextDocumentNumber(tx, 'CUSTOMER');
      const created = await tx.customer.create({
        data: {
          code: customerCode,
          name: input.customerName || phone,
          primaryPhone: phone,
          altPhone: input.customerAltPhone,
          addresses: {
            create: {
              addressLine: input.deliveryAddress || '—',
              district: input.deliveryDistrict || '—',
              upazila: input.deliveryUpazila,
              isDefault: true,
            },
          },
        },
        select: { id: true },
      });
      customerId = created.id;
    }

    const inStore = input.channel === 'IN_STORE';
    const requestedHoldUntil = input.holdUntil ?? null;
    const holdUntil = resolveHoldUntil(requestedHoldUntil);
    if (inStore && (holdUntil || input.initialStatus === 'PRE_ORDER' || input.initialStatus === 'ON_HOLD')) {
      const fieldErrors: Record<string, string[]> = {};
      if (holdUntil) fieldErrors.holdUntil = ['Not available for an in-store sale'];
      if (input.initialStatus === 'PRE_ORDER' || input.initialStatus === 'ON_HOLD') fieldErrors.initialStatus = ['Not available for an in-store sale'];
      throw new ValidationError('A counter sale cannot have a Hold until date, be a pre-order, or be on hold — the goods leave with the customer.', fieldErrors);
    }
    // A requested delivery date parks the order unless the user explicitly chose Pre-order.
    const initialStatus = holdUntil && input.initialStatus !== 'PRE_ORDER' ? 'ON_HOLD' : input.initialStatus;

    /*
     * §2: a single line beyond Available makes the whole order a Pre-order —
     * nothing is reserved and no partial promise is made. The one exception is a
     * deliberate On hold: the user asked to park the order, so it opens On hold
     * even when it is short (and still reserves nothing).
     */
    const availability = await getAvailability(input.storeId, input.lines.map((line) => line.stockItemId));
    const shortLines = inStore
      ? []
      : input.lines.filter((line) => line.quantity > (availability.get(line.stockItemId)?.available ?? 0));
    const requestedStatus: OrderLineStatus = inStore
      ? 'DELIVERED'
      : initialStatus === 'ON_HOLD'
        ? 'ON_HOLD'
        : initialStatus === 'PRE_ORDER'
          ? 'PRE_ORDER'
          : 'PENDING';
    const keepPaused = initialStatus === 'ON_HOLD' || initialStatus === 'PRE_ORDER';
    const lineStatus: OrderLineStatus = shortLines.length > 0 && !keepPaused ? 'PRE_ORDER' : requestedStatus;
    const status = deriveOrderStatus(input.lines.map((line) => ({ status: lineStatus, quantity: line.quantity }))) ?? 'PENDING';

    const order = await tx.order.create({
      data: {
        code,
        channel: input.channel,
        storeId: input.storeId,
        orderDate: input.orderDate ? parseBusinessDate(input.orderDate) : new Date(),
        holdUntil,
        status,
        courierStatus: 'NOT_BOOKED',
        settlementStatus: inStore ? 'SETTLED' : 'UNSETTLED',
        customerId,
        customerName: input.customerName,
        customerPhone: phone,
        customerAltPhone: input.customerAltPhone,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        internalNote: holdUntilNote(input.internalNote, requestedHoldUntil),
        courierNote: (input.courierNote ?? null),
        grossAmount: totals.grossAmount,
        lineDiscountTotal: totals.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: totals.orderDiscountAmount,
        deliveryCharge: totals.deliveryCharge,
        customerCollectable: totals.customerCollectable,
        amountPaid: inStore ? totals.customerCollectable : input.amountPaid ? dec(input.amountPaid) : null,
        collectedAmount: inStore ? totals.customerCollectable : input.amountPaid ? dec(input.amountPaid) : dec(0),
        isPriceOverridden: input.lines.some((line) => line.discountType === 'FIXED' && dec(line.discountValue ?? 0).greaterThan(0)),
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        ...(ecommerce
          ? {
              ecommerceOrder: {
                create: {
                  site: { connect: { id: ecommerce.siteId } },
                  customerAccount: ecommerce.customerAccountId ? { connect: { id: ecommerce.customerAccountId } } : undefined,
                  requestHash: ecommerce.requestHash ?? null,
                  externalOrderId: ecommerce.externalOrderId ?? null,
                  isTest: ecommerce.isTest ?? false,
                  paymentMethod: ecommerce.paymentMethod ?? 'COD',
                  paymentStatus: ecommerce.paymentStatus ?? 'UNPAID',
                },
              },
            }
          : {}),
        ...(inStore ? { confirmedAt: new Date(), deliveredAt: new Date() } : {}),
        lines: {
          create: input.lines.map((line, index) => {
            const item = stockItems.find((candidate) => candidate.id === line.stockItemId)!;
            const referencePrice = item.discountPrice ?? item.sellingPrice;
            const overridden = !dec(line.unitPrice).equals(referencePrice);
            const priced = totals.lines[index];
            return {
              stockItemId: item.id,
              position: index,
              productTitle: item.product.title,
              variantLabel: item.variantLabel,
              sku: item.sku,
              imageUrl: item.imageUrl,
              productType: item.product.productType,
              listPrice: item.listPrice,
              attributesSnapshot: item.variant ? item.variant.attributes.map((attribute) => attribute.attributeValue.value) : [],
              quantity: line.quantity,
              unitPrice: dec(line.unitPrice),
              isPriceOverridden: overridden,
              discountType: line.discountType ?? null,
              discountValue: line.discountValue ? dec(line.discountValue) : null,
              lineDiscount: priced.lineDiscount,
              lineTotal: priced.lineTotal,
              status: inStore ? ('DELIVERED' as OrderLineStatus) : lineStatus,
              productCostSnapshot: item.variant?.cost ?? null,
              costSnapshotAt: new Date(),
            };
          }),
        },
      },
      select: { id: true, code: true, lines: { select: { id: true, stockItemId: true, quantity: true } } },
    });

    // Opening movements for quantities that exist at creation time.
    const openingMovements = inStore
      ? order.lines.map((line) => ({
          stockItemId: line.stockItemId,
          sourceBucket: 'AVAILABLE' as const,
          destinationBucket: 'COMPLETE' as const,
          sourceStoreId: input.storeId,
          destinationStoreId: input.storeId,
          quantity: line.quantity,
          type: 'ORDER_STATUS' as const,
          referenceType: 'ORDER' as const,
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: line.id,
          reason: 'In-store sale handed to the customer',
        }))
      : lineStatus === 'PENDING'
        ? order.lines.map((line) => ({
            stockItemId: line.stockItemId,
            sourceBucket: 'AVAILABLE' as const,
            destinationBucket: 'BOOKED' as const,
            sourceStoreId: input.storeId,
            destinationStoreId: input.storeId,
            quantity: line.quantity,
            type: 'ORDER_STATUS' as const,
            referenceType: 'ORDER' as const,
            referenceId: order.id,
            referenceNumber: order.code,
            orderLineId: line.id,
            reason: 'Order reserved stock',
          }))
        : [];
    if (openingMovements.length > 0) {
      const { applyMovements } = await import('@/features/inventory/application/movement.service');
      await applyMovements(tx, openingMovements, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }

    if (shortLines.length > 0) {
      // The alert is raised either way: staff need to know the promise is short
      // whether the order opened as a Pre-order or was parked On hold.
      await tx.orderDeliveryLog.create({
        data: {
          orderId: order.id,
          event: 'PRE_ORDER_SHORTAGE',
          detail: `Opened${lineStatus === 'PRE_ORDER' ? ' as a pre-order' : ' on hold'}: ${shortLines.map((line) => stockItems.find((item) => item.id === line.stockItemId)?.sku ?? 'item').join(', ')} exceed available stock. Nothing was reserved.`,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }
    await writeStatusHistory(tx, {
      orderId: order.id,
      from: null,
      to: status,
      scope: 'ORDER',
      user,
      reason: shortLines.length > 0
        ? 'Created as a pre-order (stock short)'
        : inStore
          ? 'In-store sale'
          : requestedHoldUntil && status === 'ON_HOLD'
            ? `Order hold until - ${requestedHoldUntil}`
            : undefined,
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_CREATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: input.storeId,
      afterData: { collectable: totals.customerCollectable.toString(), lines: input.lines.length, status },
    });
    await recalculateOrderFinancials(tx, order.id);
    if (ecommerce) await enqueueEcommerceTrackingEvent(tx, order.id, 'order.created');
    return order;
  };
  return transaction ? create(transaction) : withTransaction(create);
}

/* -------------------------------------------------------------------------- */
/* Edit                                                                        */
/* -------------------------------------------------------------------------- */

export async function assertOrderEditable(user: SessionUser, orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { storeId: true, status: true, isExchange: true, courierStatus: true, settlementStatus: true, consignment: { select: { id: true } } },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(order);
  if (!user.isAdministrator && !user.permissions.has('orders.edit')) {
    throw new ForbiddenError('You need the "orders.edit" permission to change this order.');
  }
  const afterDispatchRestricted =
    !STAFF_EDITABLE_ORDER.includes(order.status) ||
    order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment) ||
    order.settlementStatus === 'SETTLED';
  if (!afterDispatchRestricted || user.isAdministrator || user.permissions.has('orders.edit_after_dispatch')) return;
  throw new DomainError(
    `A ${ORDER_STATUS_LABELS[order.status].toLowerCase()} order or courier-booked order can only be edited with the "orders.edit_after_dispatch" permission.`,
    'EDIT_REQUIRES_ADMIN',
  );
}

/**
 * Edits an order while its quantities are still pre-dispatch. Customer details
 * and money always stay editable (with the right permission); line quantities
 * only move while every line is pre-dispatch, and the reservation is adjusted
 * line behaviour.
 */
export async function updateOrder(user: SessionUser, rawInput: UpdateOrderInput): Promise<void> {
  if (!user.isAdministrator && !user.permissions.has('orders.edit')) {
    throw new ForbiddenError('You need the "orders.edit" permission to change this order.');
  }
  const canEditAfterDispatch = user.isAdministrator || user.permissions.has('orders.edit_after_dispatch');
  const input = normalizeDeliveryLocation(rawInput);
  await withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `order.update.${input.orderId}`);
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        status: true,
        isExchange: true,
        courierStatus: true,
        settlementStatus: true,
        customerId: true,
        holdUntil: true,
        internalNote: true,
        lines: {
          select: {
            id: true, stockItemId: true, quantity: true, status: true, productTitle: true, variantLabel: true,
            sku: true, imageUrl: true, productType: true, listPrice: true, unitPrice: true, isPriceOverridden: true,
            discountType: true, discountValue: true, lineDiscount: true, lineTotal: true, productCostSnapshot: true, costSnapshotAt: true,
            returnedQuantity: true, exchangedQuantity: true,
            returnEntries: { select: { id: true } }, exchangeLinks: { select: { id: true } }, refunds: { select: { id: true } },
          },
        },
        consignment: { select: { id: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    if (order.version !== input.expectedVersion) throw new VersionConflictError('order');

    const dispatchedOrLater = !STAFF_EDITABLE_ORDER.includes(order.status);
    const courierBooked = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
    if ((dispatchedOrLater || courierBooked) && !canEditAfterDispatch) {
      throw new DomainError('This order has already been booked or dispatched. Editing requires the "orders.edit_after_dispatch" permission.', 'EDIT_AFTER_DISPATCH');
    }
    if (order.settlementStatus === 'SETTLED' && !canEditAfterDispatch) {
      throw new DomainError('Settled orders cannot be edited.', 'SETTLED_LOCKED');
    }
    if ((dispatchedOrLater || courierBooked || order.settlementStatus === 'SETTLED') && (input.reason?.trim().length ?? 0) < 5) {
      throw new ValidationError('An edit after dispatch, courier booking, or settlement requires a reason of at least 5 characters.', { reason: ['Required'] });
    }

    const holdUntil = resolveHoldUntil(input.holdUntil, order.holdUntil);
    const holdUntilDateKey = holdUntilKey(holdUntil);
    const noteInput = input.internalNote === undefined ? order.internalNote : input.internalNote;
    const internalNote = holdUntilNote(noteInput, holdUntilDateKey);
    const shouldTransitionToHold = Boolean(holdUntil) && order.status !== 'ON_HOLD' && order.status !== 'PRE_ORDER';
    if (shouldTransitionToHold && !PRE_DISPATCH_ORDER_STATUSES.includes(order.status)) {
      throw new ValidationError('A Hold until date can only be set on a pre-dispatch order.', { holdUntil: ['This order is no longer in a holdable workflow state.'] });
    }

    const requestedIds = input.lines.map((line) => line.stockItemId);
    if (new Set(requestedIds).size !== requestedIds.length) throw new ValidationError('Duplicate items on the order.', { lines: ['Duplicate item'] });
    const totals = priceOrder(input);
    const items = await tx.stockItem.findMany({
      where: { id: { in: requestedIds } },
      select: {
        id: true, sku: true, title: true, variantLabel: true, listPrice: true, sellingPrice: true,
        discountPrice: true, imageUrl: true, productId: true,
        product: { select: { title: true, productType: true } },
        variant: { select: { cost: true, attributes: { select: { attributeValue: { select: { value: true } } } } } },
      },
    });
    if (items.length !== requestedIds.length) throw new ValidationError('One or more items are no longer available.');

    const isEditableCancelledLine = (line: (typeof order.lines)[number]) =>
      order.status === 'CANCELLED' &&
      line.status === 'CANCELLED' &&
      line.returnedQuantity === 0 &&
      line.exchangedQuantity === 0 &&
      line.returnEntries.length === 0 &&
      line.exchangeLinks.length === 0 &&
      line.refunds.length === 0;
    const historyLines = order.lines.filter((line) =>
      !isEditableCancelledLine(line) && (
        !PRE_DISPATCH_LINE.includes(line.status) ||
        line.returnEntries.length > 0 ||
        line.exchangeLinks.length > 0 ||
        line.refunds.length > 0
      ),
    );
    const historyQuantityByStock = new Map<string, number>();
    for (const line of historyLines) {
      historyQuantityByStock.set(line.stockItemId, (historyQuantityByStock.get(line.stockItemId) ?? 0) + line.quantity);
    }
    const requestedByStock = new Map(input.lines.map((line) => [line.stockItemId, line]));
    for (const [stockItemId, historyQuantity] of historyQuantityByStock) {
      const requested = requestedByStock.get(stockItemId);
      if ((requested?.quantity ?? 0) < historyQuantity) {
        throw new DomainError(
          `${historyLines.find((line) => line.stockItemId === stockItemId)?.productTitle ?? 'This item'} has ${historyQuantity} unit(s) with delivery, return or exchange history and cannot be reduced below that quantity.`,
          'OUTCOME_QUANTITY_LOCKED',
        );
      }
    }

    // Preserve the line identity for every reservation delta. New lines are
    // created below before their movement is posted, so they also get a real FK.
    const reservationLinesByStock = new Map<string, (typeof order.lines)[number][]>();
    for (const line of order.lines) {
      if (!lineStatusHoldsReservation(line.status)) continue;
      const reservingLines = reservationLinesByStock.get(line.stockItemId) ?? [];
      reservingLines.push(line);
      reservationLinesByStock.set(line.stockItemId, reservingLines);
    }
    const defaultLineStatus = order.status === 'CANCELLED'
      ? 'CANCELLED'
      : order.lines.find((line) => PRE_DISPATCH_LINE.includes(line.status))?.status ?? 'PENDING';
    const retainedLineIdByStock = new Map<string, string>();
    const targetLineStatusByStock = new Map<string, OrderLineStatus>();
    const keepLineIds: string[] = [];
    for (const [index, lineInput] of input.lines.entries()) {
      const item = items.find((candidate) => candidate.id === lineInput.stockItemId)!;
      const referencePrice = item.discountPrice ?? item.sellingPrice;
      const priced = totals.lines[index];
      const existing = order.lines.find((line) =>
        line.stockItemId === lineInput.stockItemId && (PRE_DISPATCH_LINE.includes(line.status) || isEditableCancelledLine(line)),
      );
      const targetLineStatus = existing?.status ?? defaultLineStatus;
      targetLineStatusByStock.set(lineInput.stockItemId, targetLineStatus);
      const data = {
        quantity: lineInput.quantity,
        unitPrice: dec(lineInput.unitPrice),
        isPriceOverridden: !dec(lineInput.unitPrice).equals(referencePrice),
        discountType: lineInput.discountType ?? null,
        discountValue: lineInput.discountValue ? dec(lineInput.discountValue) : null,
        lineDiscount: priced.lineDiscount,
        lineTotal: priced.lineTotal,
        productTitle: item.product.title,
        variantLabel: item.variantLabel,
        sku: item.sku,
        imageUrl: item.imageUrl,
        productType: item.product.productType,
        listPrice: item.listPrice,
        attributesSnapshot: item.variant ? item.variant.attributes.map((attribute) => attribute.attributeValue.value) : [],
        productCostSnapshot: item.variant?.cost ?? null,
        costSnapshotAt: new Date(),
      };
      if (existing) {
        await tx.orderLine.update({ where: { id: existing.id }, data: { ...data, position: index } });
        keepLineIds.push(existing.id);
        retainedLineIdByStock.set(lineInput.stockItemId, existing.id);
      } else {
        const created = await tx.orderLine.create({
          data: {
            ...data,
            orderId: order.id,
            stockItemId: item.id,
            position: index,
            status: targetLineStatus,
          },
          select: { id: true },
        });
        keepLineIds.push(created.id);
        retainedLineIdByStock.set(lineInput.stockItemId, created.id);
      }
    }

    const releases: MovementInput[] = [];
    const reservations: MovementInput[] = [];
    const operationId = randomUUID();
    const stockIds = new Set([...reservationLinesByStock.keys(), ...requestedByStock.keys()]);
    for (const stockItemId of stockIds) {
      const priorLines = reservationLinesByStock.get(stockItemId) ?? [];
      const requested = requestedByStock.get(stockItemId);
      const targetStatus = targetLineStatusByStock.get(stockItemId);
      const targetReserved = requested && targetStatus && lineStatusHoldsReservation(targetStatus) ? requested.quantity : 0;
      const retainedLineId = retainedLineIdByStock.get(stockItemId);
      const retainedReservation = priorLines.find((line) => line.id === retainedLineId);
      const retainedBefore = retainedReservation?.quantity ?? 0;

      // A document edit consolidates active quantities onto its retained line.
      // Release every other line to that line's own FK before reserving any
      // increase, keeping the full action atomic under the caller's transaction.
      for (const line of priorLines) {
        if (line.id === retainedLineId) continue;
        releases.push({
          stockItemId,
          sourceBucket: 'BOOKED',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: line.quantity,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: line.id,
          operationId,
          reason: 'Order edited: reservation moved off a retired line',
        });
      }

      const retainedDelta = targetReserved - retainedBefore;
      if (retainedDelta > 0) {
        if (!retainedLineId) throw new ConflictError('Could not find the order line for a reservation increase.');
        reservations.push({
          stockItemId,
          sourceBucket: 'AVAILABLE',
          destinationBucket: 'BOOKED',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: retainedDelta,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: retainedLineId,
          operationId,
          reason: 'Order edited: reservation increased',
        });
      } else if (retainedDelta < 0) {
        releases.push({
          stockItemId,
          sourceBucket: 'BOOKED',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: -retainedDelta,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: retainedLineId!,
          operationId,
          reason: 'Order edited: reservation released',
        });
      }
    }
    if (releases.length > 0) {
      await applyMovements(tx, releases, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }
    if (reservations.length > 0) {
      await applyMovements(tx, reservations, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }

    for (const line of order.lines) {
      if (keepLineIds.includes(line.id)) continue;
      if (isEditableCancelledLine(line)) continue;
      if (!PRE_DISPATCH_LINE.includes(line.status) || line.returnEntries.length > 0 || line.exchangeLinks.length > 0 || line.refunds.length > 0) {
        throw new DomainError('An order line with dispatch, return, exchange or refund history cannot be removed.', 'LINE_LOCKED');
      }
      // Retain the row: posted movements are foreign-keyed to their document
      // line and neither the line nor its ledger history may be deleted.
      await tx.orderLine.update({ where: { id: line.id }, data: { status: 'CANCELLED' } });
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: line.status,
          toStatus: 'CANCELLED',
          scope: 'LINE',
          orderLineId: line.id,
          quantity: line.quantity,
          reason: 'Line removed during order edit',
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    if (order.customerId) await syncCustomerAddress(tx, order.customerId, input);

    const claimed = await tx.order.updateMany({
      where: { id: order.id, version: input.expectedVersion },
      data: {
        customerName: input.customerName,
        customerPhone: normalizePhone(input.customerPhone) ?? input.customerPhone,
        customerAltPhone: input.customerAltPhone,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        internalNote,
        holdUntil,
        courierNote: input.courierNote ?? null,
        grossAmount: totals.grossAmount,
        lineDiscountTotal: totals.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: totals.orderDiscountAmount,
        deliveryCharge: totals.deliveryCharge,
        customerCollectable: totals.customerCollectable,
        isPriceOverridden: input.lines.some((line) => line.discountType === 'FIXED' && dec(line.discountValue ?? 0).greaterThan(0)),
        hasIncompleteCost: input.lines.some((line) => {
          const item = items.find((candidate) => candidate.id === line.stockItemId);
          return !item?.variant?.cost;
        }),
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) throw new VersionConflictError('order');
    const statusChange = shouldTransitionToHold
      ? await changeOrderStatus(user, {
          orderId: order.id,
          status: 'ON_HOLD',
          reason: holdUntilDateKey ? `Order hold until - ${holdUntilDateKey}` : 'Order placed on hold with a requested date',
        }, tx)
      : null;
    if (!statusChange) await recalculateOrderFinancials(tx, order.id);
    await recordActivity(tx, user, {
      module: 'orders',
      action: dispatchedOrLater ? 'ORDER_EDITED_AFTER_DISPATCH' : 'ORDER_UPDATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason ?? null,
      beforeData: { lines: order.lines.length, status: order.status, holdUntil: holdUntilKey(order.holdUntil) },
      afterData: { collectable: totals.customerCollectable.toString(), lines: input.lines.length, status: statusChange?.to ?? order.status, holdUntil: holdUntilDateKey },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
  });
}

function requireManualOrderLabelPermission(user: SessionUser): void {
  if (!user.isAdministrator && !user.permissions.has('orders.labels.manage')) {
    throw new ForbiddenError('You need the "orders.labels.manage" permission to manage manual order labels.');
  }
}

function normalizedLabelInput(text: string): { text: string; normalizedText: string } {
  const normalizedText = normalizeOrderLabelText(text);
  if (!normalizedText) throw new ValidationError('Enter a label.');
  if (normalizedText.length > 100) throw new ValidationError('Labels are limited to 100 characters.');
  return { text: text.trim().replace(/\s+/g, ' '), normalizedText };
}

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
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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

/* -------------------------------------------------------------------------- */
/* Shortages                                                                   */
/* -------------------------------------------------------------------------- */

export type StockShortage = {
  lineId: string;
  sku: string;
  productTitle: string;
  required: number;
  available: number;
  shortBy: number;
};

/** What an order's pre-dispatch quantities still need from this store. */
export async function stockShortagesFor(orderId: string, user?: SessionUser): Promise<StockShortage[]> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      storeId: true,
      lines: {
        where: { status: { in: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'] } },
        select: { id: true, stockItemId: true, sku: true, productTitle: true, quantity: true, status: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (user && !canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  const availability = await getAvailability(order.storeId, order.lines.map((line) => line.stockItemId));
  const shortages: StockShortage[] = [];
  for (const line of order.lines) {
    const balance = availability.get(line.stockItemId);
    // The order's own booking is not "available"; it is already promised to it.
    const available = (balance?.available ?? 0) + (line.status === 'PENDING' || line.status === 'CONFIRMED' || line.status === 'READY_TO_DISPATCH' ? line.quantity : 0);
    if (available < line.quantity) {
      shortages.push({
        lineId: line.id,
        sku: line.sku,
        productTitle: line.productTitle,
        required: line.quantity,
        available: Math.max(0, available),
        shortBy: line.quantity - Math.max(0, available),
      });
    }
  }
  return shortages;
}

/* -------------------------------------------------------------------------- */
/* Order-level status changes (always executed through line transitions)       */
/* -------------------------------------------------------------------------- */

type OrderForTransition = {
  id: string;
  code: string;
  storeId: string;
  status: OrderStatus;
  version: number;
  readyParcelRackOutBatchId: string | null;
  isExchange: boolean;
  courierStatus: CourierStatus;
  consignment: { id: string; cancelledAt: Date | null } | null;
  lines: Array<{ id: string; stockItemId: string; status: OrderLineStatus; quantity: number; returnedQuantity: number; exchangedQuantity: number }>;
};

async function loadOrderForTransition(tx: Tx, orderId: string): Promise<OrderForTransition> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, code: true, storeId: true, status: true, version: true, readyParcelRackOutBatchId: true, isExchange: true, courierStatus: true,
      consignment: { select: { id: true, cancelledAt: true } },
      lines: { orderBy: { position: 'asc' }, select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return order;
}

/** Non-empty movementIds identify batches confirmed under the former in-transit-on-pack semantics. */
async function readyParcelMovementIds(tx: Tx, orderId: string, batchId: string): Promise<string[]> {
  const entry = await tx.readyParcelBatchOrder.findFirst({
    where: { orderId, batchId },
    select: { movementIds: true },
  });
  if (!entry || !Array.isArray(entry.movementIds)) return [];
  return entry.movementIds.filter((value): value is string => typeof value === 'string');
}

function requirePermission(user: SessionUser, permission: string): void {
  if (!user.isAdministrator && !user.permissions.has(permission as never)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
  }
}

/**
 * The physical handover, inside the caller's transaction (policy §3.3.5).
 *
 * Shared by the dispatch action (`markOrderDispatched`) and the general status
 * change (`changeOrderStatus` with target `DISPATCHED`) so both paths stamp
 * every active Ready-to-dispatch or Packaged line, move its units `Booked →
 * Outgoing transit` when needed, record `dispatchedAt`, and write the same
 * history, delivery log, profit and activity rows exactly once.
 */
async function dispatchOrderTx(
  tx: Tx,
  user: SessionUser,
  order: OrderForTransition,
  reason: string,
  confirmRackOutWarning = false,
): Promise<{ from: OrderStatus; moved: number }> {
  if (order.status !== 'READY_TO_DISPATCH' && order.status !== 'PACKAGED') {
    throw new DomainError(
      `Only a Ready to dispatch or Packaged order can be dispatched (currently ${ORDER_STATUS_LABELS[order.status].toLowerCase()}).`,
      'ORDER_NOT_READY_TO_DISPATCH',
    );
  }
  if (order.status === 'READY_TO_DISPATCH' && order.readyParcelRackOutBatchId) {
    throw new DomainError('The Ready-to-dispatch order still references a Ready Parcel batch. Contact an administrator before dispatch.', 'PACKAGED_INVENTORY_MISMATCH');
  }
  if (order.status === 'PACKAGED' && !order.readyParcelRackOutBatchId) {
    throw new DomainError('The Packaged order has no confirmed Ready Parcel batch. Contact an administrator before dispatch.', 'PACKAGED_INVENTORY_MISMATCH');
  }
  if (order.status === 'READY_TO_DISPATCH' && !confirmRackOutWarning) {
    throw new DomainError(
      'Confirm the rack-out warning before dispatching: this creates pending rack-out work and does not deduct rack quantities.',
      'RACK_OUT_CONFIRMATION_REQUIRED',
    );
  }
  if (order.courierStatus === 'NOT_BOOKED' || !order.consignment) {
    throw new DomainError('Book the courier before marking this order dispatched.', 'COURIER_NOT_BOOKED');
  }
  if (order.consignment.cancelledAt || order.courierStatus === 'CANCELLED') {
    throw new DomainError(
      'The courier booking for this order was cancelled. Book a live parcel before marking it dispatched.',
      'COURIER_NOT_BOOKED',
    );
  }

  const legacyMovementIds = order.status === 'PACKAGED' && order.readyParcelRackOutBatchId
    ? await readyParcelMovementIds(tx, order.id, order.readyParcelRackOutBatchId)
    : [];
  const expectedLineStatus = order.status === 'PACKAGED' ? 'PACKAGED' : 'READY_TO_DISPATCH';
  const activeLines = order.lines.filter((line) => line.status !== 'CANCELLED');
  if (activeLines.length === 0 || activeLines.some((line) => line.status !== expectedLineStatus)) {
    throw new DomainError('This order has mixed or non-dispatchable line quantities; resolve them in the order workflow first.', 'NOTHING_TO_DISPATCH');
  }
  const transitions = activeLines.map((line) => ({
    line,
    request: { lineId: line.id, quantity: line.quantity, targetStatus: 'DISPATCHED' as OrderLineStatus },
  }));
  await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
    orderId: order.id,
    orderCode: order.code,
    orderStoreId: order.storeId,
    transitions,
    reason,
    orderLevelMove: true,
    // Historical batches moved Booked → Outgoing transit during confirmation.
    // New Ready Parcel batches leave it Booked until this handoff.
    skipInventoryMovements: order.status === 'PACKAGED' && legacyMovementIds.length > 0,
    // New packaged stock is already physically out of its rack. Post its ledger
    // movement now, but do not create a duplicate pending rack-out task.
    suppressRackPendingUpdate: order.status === 'PACKAGED' && legacyMovementIds.length === 0,
  });
  const dispatchedAt = new Date();
  await tx.order.update({
    where: { id: order.id },
    data: { dispatchedAt, status: 'DISPATCHED' },
  });
  await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      fromStatus: order.status,
      toStatus: 'DISPATCHED',
      scope: 'ORDER',
      reason,
      actorId: user.id,
      actorName: user.name,
    },
  });
  await tx.orderDeliveryLog.create({
    data: { orderId: order.id, event: 'DISPATCHED', detail: reason, actorId: user.id, actorName: user.name },
  });
  await recalculateOrderFinancials(tx, order.id);
  await recordActivity(tx, user, {
    module: 'orders',
    action: 'ORDER_DISPATCHED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    beforeData: { status: order.status },
    afterData: { status: 'DISPATCHED', lines: activeLines.length, readyParcelLegacyMovement: legacyMovementIds.length > 0 },
  });
  return { from: order.status, moved: activeLines.length };
}

/**
 * Moves the whole order to a pre-dispatch status — or records the physical
 * dispatch — by moving every active line quantity. Cancellation releases
 * reservations and leaves the courier booking untouched (staff are warned, the
 * parcel is preserved). A reason of at least 5 characters is required for a
 * cancellation or any override; other moves may carry an optional note.
 */
export async function changeOrderStatus(
  user: SessionUser,
  input: { orderId: string; status: OrderStatus; reason?: string | null; override?: boolean; confirmRackOutWarning?: boolean },
  transaction?: Tx,
  options: { allowExchangeCancellation?: boolean } = {},
): Promise<{ from: OrderStatus; to: OrderStatus; affectedLines: number }> {
  // Dispatch is a workflow action, not a freely picked status: it bypasses the
  // manual-target guard below and is authorised by orders.mark_dispatched.
  const dispatching = input.status === 'DISPATCHED';
  if (!dispatching && !ORDER_WORKFLOW_TARGETS.includes(input.status)) {
    throw new ValidationError(`${ORDER_STATUS_LABELS[input.status]} is derived from line quantities and cannot be set directly.`);
  }
  const override = Boolean(input.override) && (user.isAdministrator || hasOrderStatusOverride(user.permissions));
  if (input.override && !override) throw new ForbiddenError('You do not have permission to override order status.');
  if (dispatching) {
    // The handover depends on a real courier booking and moves stock; an
    // override would relabel the order without either, so it is never allowed.
    if (input.override) {
      throw new ValidationError('Dispatch is the physical courier handover and cannot be forced with a status override.');
    }
    requirePermission(user, 'orders.mark_dispatched');
  } else if (!override) {
    requirePermission(user, input.status === 'CANCELLED' ? 'orders.cancel' : input.status === 'ON_HOLD' ? 'orders.hold' : 'orders.confirm');
  }
  const reasonText = input.reason?.trim() ?? '';
  if (input.status === 'CANCELLED' && reasonText.length < 5) {
    throw new ValidationError('A cancellation reason of at least 5 characters is required.', { reason: ['Required'] });
  }
  if (override && reasonText.length < 5) {
    throw new ValidationError('An override reason of at least 5 characters is required.', { reason: ['Required'] });
  }

  const execute = async (tx: Tx) => {
    const order = await loadOrderForTransition(tx, input.orderId);
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    if (order.status === 'PACKAGED' && !dispatching && !['ON_HOLD', 'PRE_ORDER', 'CANCELLED'].includes(input.status)) {
      throw new DomainError('A Packaged order can only be dispatched, placed On hold, moved to Pre-order, or cancelled.', 'PACKAGED_ORDER_LOCKED');
    }
    const legacyPackagedMovementIds = order.status === 'PACKAGED'
      ? order.readyParcelRackOutBatchId
        ? await readyParcelMovementIds(tx, order.id, order.readyParcelRackOutBatchId)
        : (() => { throw new DomainError('The Packaged order has no confirmed Ready Parcel batch.', 'PACKAGED_INVENTORY_MISMATCH'); })()
      : [];
    if (input.status === 'CANCELLED' && order.isExchange && !options.allowExchangeCancellation) {
      throw new DomainError('Exchange replacements must be cancelled through the linked exchange workflow.', 'EXCHANGE_MANAGED');
    }

    if (dispatching) {
      const result = await dispatchOrderTx(tx, user, order, reasonText || 'Parcel dispatched', Boolean(input.confirmRackOutWarning));
      await enqueueEcommerceTrackingEvent(tx, input.orderId, 'order.dispatched');
      return { from: result.from, to: 'DISPATCHED' as OrderStatus, affectedLines: result.moved };
    }

    if (['DISPATCHED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING'].includes(order.status) && input.status !== 'CANCELLED') {
      throw new DomainError('A dispatched order can only change through its line quantities.', 'DERIVED_STATUS');
    }

    /*
     * §3.2: once a courier holds the parcel an order can never go back to
     * Pending or Confirmed — the booking exists and the goods are promised to a
     * courier. On hold and Pre-order are the only pauses available, including
     * when reopening a cancelled order that still keeps its booking.
     */
    const booked = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
    if (booked && (input.status === 'PENDING' || input.status === 'CONFIRMED')) {
      throw new DomainError(
        'A booked order cannot return to Pending or Confirmed. Use On hold or Pre-order to pause it.',
        'ORDER_BOOKED',
      );
    }

    const target = lineStatusForOrderTarget(input.status);
    if (!target) throw new DomainError('That status is not a line status.', 'INVALID_TARGET');
    /*
     * Once the parcel has left, the goods are physically out of the shop: a
     * cancellation would silently put the reserved units back on the shelf while
     * they are with the courier, and drag the header back out of Dispatched. The
     * honest paths from here are a recorded delivery outcome or return processing,
     * plus a courier cancellation on the booking itself.
     */
    if (POST_DISPATCH_ORDER_STATUSES.includes(order.status) && input.status === 'CANCELLED') {
      throw new DomainError(
        'A dispatched order cannot be cancelled: the goods are with the courier. Record the delivery or return outcome instead.',
        'ALREADY_DISPATCHED',
      );
    }
    if (target === 'CANCELLED') {
      const dispatched = order.lines.filter((line) => !['CANCELLED', 'DELIVERED', 'RETURNED', 'DAMAGED', 'LOST', 'EXCHANGED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'DISPATCHED'].includes(line.status));
      if (dispatched.length === 0) throw new DomainError('There is nothing left to cancel on this order.', 'NOTHING_TO_CANCEL');
      const irreversible = order.lines.filter((line) => ['DISPATCHED', 'RETURN_PROCESSING', 'DELIVERED', 'RETURNED', 'DAMAGED', 'LOST', 'EXCHANGED'].includes(line.status));
      const transitions = dispatched.map((line) => ({
        line,
        request: { lineId: line.id, quantity: line.quantity, targetStatus: 'CANCELLED' as OrderLineStatus },
      }));
      await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
        orderId: order.id,
        orderCode: order.code,
        orderStoreId: order.storeId,
        transitions,
        reason: reasonText || 'Order cancelled',
        orderLevelMove: true,
        skipInventoryMovements: order.status === 'PACKAGED' && legacyPackagedMovementIds.length > 0,
      });
      if (irreversible.length > 0) {
        await tx.orderDeliveryLog.create({
          data: {
            orderId: order.id,
            event: 'CANCEL_WITH_DISPATCHED_LINES',
            detail: `${irreversible.length} line(s) were already dispatched and are preserved; the courier booking was left untouched.`,
            actorId: user.id,
            actorName: user.name,
          },
        });
      }
      await tx.order.update({ where: { id: order.id }, data: { cancelledAt: new Date(), cancelReason: reasonText || null } });
    } else {
      /*
       * Reopening a cancelled order (§3.1) moves its cancelled lines back, so
       * Cancelled counts as movable here even though it is not a pre-dispatch
       * status. A settled line (delivered, returned, …) is never pulled back.
       */
      const active = order.lines.filter((line) => PRE_DISPATCH_LINE.includes(line.status) || line.status === 'CANCELLED');
      if (active.length === 0) throw new DomainError('There is nothing left to move on this order.', 'NOTHING_TO_MOVE');
      /*
       * This is an order-level move, so the *order* matrix decides whether it is
       * allowed (policy §3.1–§3.2). The line matrix only governs the
       * post-dispatch statuses a single line can take in the Return & Delivery
       * tab (§4), which is why order-level targets have no line-level edge.
       */
      if (order.status !== input.status && !canTransitionOrder(order.status, input.status) && !override) {
        throw new DomainError(
          `Cannot move a ${ORDER_STATUS_LABELS[order.status].toLowerCase()} order to ${ORDER_STATUS_LABELS[input.status].toLowerCase()}.`,
          'INVALID_TRANSITION',
        );
      }
      const transitions = active.filter((line) => line.status !== target).map((line) => ({
        line,
        request: { lineId: line.id, quantity: line.quantity, targetStatus: target },
      }));
      if (transitions.length > 0) {
        await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
          orderId: order.id,
          orderCode: order.code,
          orderStoreId: order.storeId,
          transitions,
          reason: reasonText || `Order moved to ${ORDER_STATUS_LABELS[input.status]}`,
          orderLevelMove: true,
          skipInventoryMovements: order.status === 'PACKAGED' && legacyPackagedMovementIds.length > 0,
        });
      }
      if (input.status === 'CONFIRMED') await tx.order.update({ where: { id: order.id }, data: { confirmedAt: new Date() } });
    }

    if (order.status === 'PACKAGED' && legacyPackagedMovementIds.length > 0) {
      const legacyReleaseMovements: MovementInput[] = order.lines
        .filter((line) => line.status === 'PACKAGED')
        .map((line) => ({
          stockItemId: line.stockItemId,
          sourceBucket: 'OUTGOING_TRANSIT',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: line.quantity,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: line.id,
          reason: `Legacy Ready Parcel package released to ${ORDER_STATUS_LABELS[input.status]}`,
          operationId: `ready-parcel-release-${order.id}`.slice(0, 60),
        }));
      if (legacyReleaseMovements.length === 0) throw new DomainError('The legacy Packaged order has no releasable line quantities.', 'PACKAGED_INVENTORY_MISMATCH');
      await applyMovements(tx, legacyReleaseMovements, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }

    if (order.status === 'PACKAGED' && !dispatching) {
      await tx.order.update({
        where: { id: order.id },
        data: {
          readyParcelRackOutBatchId: null,
          packagedAt: null,
          packagedById: null,
          packagedByName: null,
          version: { increment: 1 },
        },
      });
    }

    await rederiveOrderStatusTx(tx, order.id, { user, reason: reasonText || `Order moved to ${ORDER_STATUS_LABELS[input.status]}` });
    await recalculateOrderFinancials(tx, order.id);
    const after = await tx.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_STATUS_CHANGED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: reasonText || null,
      beforeData: { status: order.status },
      afterData: { status: after.status },
    });
    await enqueueEcommerceTrackingEvent(tx, order.id, `order.${after.status.toLowerCase()}`);
    return { from: order.status, to: after.status, affectedLines: order.lines.length };
  };
  return transaction ? execute(transaction) : withTransaction(execute);
}

/* -------------------------------------------------------------------------- */
/* Line-level processing (Return & Delivery tab)                               */
/* -------------------------------------------------------------------------- */

export type LineStatusChange = {
  lineId: string;
  quantity: number;
  targetStatus: OrderLineStatus;
  transitStoreId?: string | null;
  reason?: string | null;
  /** Required for a direct DISPATCHED → RETURNED courier outcome. */
  physicallyReceivedAndInspected?: boolean;
};

/**
 * Processes quantity outcomes: the only way a line status changes after
 * dispatch. Validates every change against the matrix, splits partial
 * quantities into their own rows and posts the matching movement.
 */
export type LineStatusChangeInput = {
  orderId: string;
  expectedVersion?: number;
  idempotencyKey?: string | null;
  reason: string;
  changes: LineStatusChange[];
};

export async function recordLineStatusChanges(
  user: SessionUser,
  input: LineStatusChangeInput,
): Promise<{ orderId: string; orderStatus: OrderStatus; lines: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }> }> {
  return withTransaction((tx) => recordLineStatusChangesTx(tx, user, input));
}

/** Applies line transitions using a transaction already owned by the caller. */
export async function recordLineStatusChangesTx(
  tx: Tx,
  user: SessionUser,
  input: LineStatusChangeInput,
): Promise<{ orderId: string; orderStatus: OrderStatus; lines: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }> }> {
  if (input.changes.length === 0) throw new ValidationError('Select at least one quantity to move.');
  if (input.reason.trim().length < 3) throw new ValidationError('Describe the reason for this change.', { reason: ['Required'] });
  await reserveIdempotencyKey(tx, input.idempotencyKey, 'order.line-status');
  const order = await loadOrderForTransition(tx, input.orderId);
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(order);
  if (input.expectedVersion !== undefined && input.expectedVersion !== order.version) throw new VersionConflictError('order');

  const linesById = new Map(order.lines.map((line) => [line.id, line]));
  const transitions = input.changes.map((change) => {
    const line = linesById.get(change.lineId);
    if (!line) throw new ValidationError('One of the selected lines no longer belongs to this order.');
    if (line.status === 'EXCHANGE_PROCESSING') {
      throw new DomainError('Receive or cancel exchange quantities through the linked exchange workflow.', 'EXCHANGE_MANAGED');
    }
    if (
      line.status === 'DISPATCHED' &&
      change.targetStatus === 'RETURNED' &&
      change.physicallyReceivedAndInspected !== true
    ) {
      throw new DomainError(
        'Confirm that the courier return has been physically received and inspected before marking it Returned.',
        'RETURN_NOT_RECEIVED_OR_INSPECTED',
      );
    }
    if (change.targetStatus === 'PACKAGED') {
      throw new DomainError('Ready Parcel packaging is the only workflow that can assign Packaged.', 'WORKFLOW_ONLY');
    }
    const permission = permissionForLineTransition(change.targetStatus);
    requirePermission(user, permission);
    /*
     * Order-level statuses move only with their workflow (booking, dispatch)
     * or with the order itself; a single line is never edited into one (§4.1).
     * Return processing → Delivered is the one documented correction for a
     * return commitment that was never received (policy §4, §7); it is paired
     * with its Return entry below, never taken as a plain outcome.
     */
    if (change.targetStatus === 'DELIVERED' && line.status === 'RETURN_PROCESSING') {
      /* allowed: reversed with its Return entry below */
    } else if (['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'CANCELLED'].includes(change.targetStatus)) {
      if (change.targetStatus === 'READY_TO_DISPATCH' || change.targetStatus === 'DISPATCHED') {
        throw new DomainError('Courier booking and dispatch have their own workflow action.', 'WORKFLOW_ONLY');
      }
      throw new DomainError('That status moves with the whole order, not one line.', 'ORDER_LEVEL_STATUS');
    }
    if (change.targetStatus === 'EXCHANGE_PROCESSING' || change.targetStatus === 'EXCHANGED') {
      throw new DomainError('Exchange processing is started by the linked exchange order.', 'EXCHANGE_MANAGED');
    }
    /*
     * Delivery outcomes are the courier's report about a parcel that has left
     * the store. A line of a not-yet-dispatched order may reach the outcome
     * transitions through the matrix, but recording one would mark goods as
     * delivered while they are still on the shelf, so the order has to be out
     * first. Dispatch is order-level; the line status only carries the outcome.
     */
    if (
      ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST'].includes(change.targetStatus) &&
      !POST_DISPATCH_ORDER_STATUSES.includes(order.status)
    ) {
      throw new DomainError(
        'Record delivery outcomes after the order is dispatched.',
        'ORDER_NOT_DISPATCHED',
      );
    }
    return {
      line,
      request: {
        lineId: line.id,
        quantity: change.quantity,
        targetStatus: change.targetStatus,
        transitStoreId: change.transitStoreId ?? order.storeId,
        reason: change.reason ?? input.reason,
      },
    };
  });

  /*
   * Return processing → Delivered is the one authorized correction here: an
   * unreceived return commitment is reversed back to Delivered (policy §4,
   * §7). It restores the previous status and reverses the movement, and it is
   * the only exception to the matrix this engine is allowed to apply.
   */
  const applied = await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
    orderId: order.id,
    orderCode: order.code,
    orderStoreId: order.storeId,
    transitions: transitions.map((entry) => (
      entry.line.status === 'RETURN_PROCESSING' && entry.request.targetStatus === 'DELIVERED'
        ? { ...entry, correction: true as const }
        : entry
    )),
    reason: input.reason,
  });
  const derived = await rederiveOrderStatusTx(tx, order.id, { user, reason: `Line outcome recorded: ${input.reason}` });
  await recalculateOrderFinancials(tx, order.id);
  if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
  await recordActivity(tx, user, {
    module: 'orders',
    action: 'LINE_STATUS_CHANGED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason: input.reason,
    beforeData: { status: order.status },
    afterData: { status: derived?.to ?? order.status, changes: applied },
  });
  await enqueueEcommerceTrackingEvent(tx, order.id, 'order.line_status_changed');
  return { orderId: order.id, orderStatus: (derived?.to ?? order.status) as OrderStatus, lines: applied };
}

/* -------------------------------------------------------------------------- */
/* Courier-driven transitions                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Moves an order's lines to Ready to dispatch after a courier booking.
 *
 * Booking a Confirmed order and resuming a booked On hold / Pre-order order both
 * land here (policy §3.2, §3.3). Lines that are already Ready to dispatch are
 * left alone, and a line that has physically shipped is never pulled back.
 */
export async function moveLinesToReady(
  tx: Tx,
  user: { id: string | null; name: string },
  orderId: string,
  orderCode: string,
  orderStoreId: string,
  reason: string,
): Promise<{ moved: number }> {
  const order = await loadOrderForTransition(tx, orderId);
  const candidates = order.lines.filter((line) => PRE_DISPATCH_LINE.includes(line.status) && line.status !== 'READY_TO_DISPATCH');
  if (candidates.length === 0) return { moved: 0 };
  const results = await applyLineTransitions(tx, { userId: user.id, userName: user.name, isSystem: user.id === null }, {
    orderId,
    orderCode,
    orderStoreId,
    transitions: candidates.map((line) => ({
      line,
      request: { lineId: line.id, quantity: line.quantity, targetStatus: 'READY_TO_DISPATCH' as OrderLineStatus },
    })),
    reason,
    orderLevelMove: true,
  });
  return { moved: results.length };
}

/**
 * After a successful courier booking: every pre-dispatch line that still owes a
 * parcel becomes Ready to dispatch (reserving it). Booking failure never reaches
 * this function, so a failed call changes nothing (§13).
 */
export async function markLinesReadyToDispatch(
  tx: Tx,
  orderId: string,
  actor: { id: string | null; name: string },
  detail: { providerName: string; trackingCode?: string | null },
): Promise<{ moved: number }> {
  const order = await loadOrderForTransition(tx, orderId);
  const candidates = order.lines.filter((line) => PRE_DISPATCH_LINE.includes(line.status) && line.status !== 'READY_TO_DISPATCH');
  if (candidates.length === 0) return { moved: 0 };
  const results = await applyLineTransitions(tx, { userId: actor.id, userName: actor.name, isSystem: actor.id === null }, {
    orderId: order.id,
    orderCode: order.code,
    orderStoreId: order.storeId,
    transitions: candidates.map((line) => ({
      line,
      request: { lineId: line.id, quantity: line.quantity, targetStatus: 'READY_TO_DISPATCH' as OrderLineStatus },
    })),
    reason: `Courier booked with ${detail.providerName}${detail.trackingCode ? ` (${detail.trackingCode})` : ''}`,
  });
  await rederiveOrderStatusTx(tx, order.id, { user: actor.id ? { id: actor.id, name: actor.name } : null, reason: 'Courier booked' });
  return { moved: results.length };
}

/**
 * Staff confirm that the parcel physically left the store.
 *
 * Dispatch is an order-level action from Ready to dispatch or Ready Parcel's
 * Packaged state and moves each active line to `DISPATCHED` (policy §3.3.5).
 * The ordinary path posts one movement per line, `Booked → Outgoing transit`;
 * Ready Parcel packaging only removes units from physical racks, so this is
 * where packaged orders record the ledger movement (without duplicate rack work).
 *
 * Lines that already settled (a partial delivery, a return in progress) keep
 * their own status; dispatch never invents a per-line outcome.
 */
export async function markOrderDispatched(
  user: SessionUser,
  input: { orderId: string; note?: string | null; confirmRackOutWarning?: boolean },
): Promise<{ moved: number }> {
  requirePermission(user, 'orders.mark_dispatched');
  return withTransaction(async (tx) => {
    const order = await loadOrderForTransition(tx, input.orderId);
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    const result = await dispatchOrderTx(tx, user, order, input.note?.trim() || 'Parcel dispatched', Boolean(input.confirmRackOutWarning));
    await enqueueEcommerceTrackingEvent(tx, order.id, 'order.dispatched');
    return { moved: result.moved };
  });
}

/* -------------------------------------------------------------------------- */
/* Detail & lists                                                              */
/* -------------------------------------------------------------------------- */

export async function getOrderDetail(id: string) {
  const order = await getOrderDetailAggregate(id);
  if (!order) throw new NotFoundError('Order');
  // Generic audit snapshots may contain sensitive before/after data, so they
  // stay a bounded, live PostgreSQL read rather than entering the Redis payload.
  const activityLogs = await loadOrderActivityLogs({ id: order.id, code: order.code, refunds: order.refunds });
  return { ...order, activityLogs };
}

/** Cache indexes are hints only; verify the order code from the PG-backed detail. */
export async function getOrderDetailByCode(code: string) {
  const normalizedCode = code.trim().toUpperCase();
  if (!normalizedCode) throw new NotFoundError('Order');
  const indexedId = await getCachedOrderIdByCode(normalizedCode);
  if (indexedId) {
    try {
      const indexedOrder = await getOrderDetail(indexedId);
      if (indexedOrder.code.toUpperCase() === normalizedCode) return indexedOrder;
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  const match = await prisma.order.findFirst({
    where: { code: { equals: normalizedCode, mode: 'insensitive' } },
    select: { id: true },
  });
  if (!match) throw new NotFoundError('Order');
  return getOrderDetail(match.id);
}

export type OrderListFilters = {
  q?: string;
  status?: OrderStatus | 'ALL';
  statuses?: OrderStatus[];
  lineStatus?: OrderLineStatus;
  courierStatus?: string;
  settlement?: string;
  storeId?: string | null;
  storeIds?: string[];
  flag?: string;
  channel?: string;
  customerName?: string;
  phone?: string;
  courierProvider?: string;
  paymentStatus?: string;
  product?: string;
  isExchange?: 'yes' | 'no';
  preorderAvailability?: 'AVAILABLE' | 'UNAVAILABLE';
  district?: string;
  from?: string;
  to?: string;
  /** Exact requested Hold until business date. */
  holdByDate?: string;
  /** Hold dates at or before the current Asia/Dhaka business day. */
  holdEnd?: boolean;
};

async function preOrderIdsByAvailability(availability: 'AVAILABLE' | 'UNAVAILABLE'): Promise<string[]> {
  // A pre-order is available as soon as every active line fits inside the
  // stored Available bucket, adding back a booking already held by that line.
  const orders = await prisma.order.findMany({
    where: { status: 'PRE_ORDER', lines: { some: { status: { in: ['PRE_ORDER', 'PENDING', 'CONFIRMED', 'ON_HOLD'] } } } },
    select: { id: true, storeId: true, lines: { where: { status: { not: 'CANCELLED' } }, select: { stockItemId: true, quantity: true, status: true } } },
  });
  if (orders.length === 0) return [];
  const storeIds = [...new Set(orders.map((order) => order.storeId))];
  const stockIds = [...new Set(orders.flatMap((order) => order.lines.map((line) => line.stockItemId)))];
  const balances = await prisma.inventoryBalance.findMany({
    where: { stockItemId: { in: stockIds }, storeId: { in: storeIds }, bucket: 'AVAILABLE' },
    select: { stockItemId: true, storeId: true, quantity: true },
  });
  const byKey = new Map(balances.map((balance) => [`${balance.stockItemId}:${balance.storeId}`, balance.quantity]));
  const wanted = availability === 'AVAILABLE';
  return orders
    .filter((order) => {
      const covered = order.lines
        .filter((line) => line.status !== 'CANCELLED')
        .every((line) => {
          const available = byKey.get(`${line.stockItemId}:${order.storeId}`) ?? 0;
          const ownBooking = line.status === 'PENDING' || line.status === 'CONFIRMED' ? line.quantity : 0;
          return available + ownBooking >= line.quantity;
        });
      return covered === wanted;
    })
    .map((order) => order.id);
}

async function outstandingExchangeOrderIds(): Promise<string[]> {
  const links = await prisma.exchangeLink.findMany({
    where: { status: 'PROCESSING', exchangeOrderId: { not: null } },
    select: { originalOrderId: true, exchangeOrderId: true },
  });
  const ids = new Set<string>();
  for (const link of links) {
    ids.add(link.originalOrderId);
    if (link.exchangeOrderId) ids.add(link.exchangeOrderId);
  }
  return [...ids];
}

async function orderListConditions(params: OrderListFilters, includeStatus: boolean): Promise<Prisma.OrderWhereInput[]> {
  const conditions: Prisma.OrderWhereInput[] = [];
  if (params.storeId) conditions.push({ storeId: params.storeId });
  else if (params.storeIds && params.storeIds.length > 0) conditions.push({ storeId: { in: params.storeIds } });
  if (includeStatus) {
    if (params.statuses && params.statuses.length > 0) conditions.push({ status: { in: params.statuses } });
    else if (params.status && params.status !== 'ALL') conditions.push({ status: params.status });
  }
  if (params.lineStatus) conditions.push({ lines: { some: { status: params.lineStatus } } });
  if (params.courierStatus) conditions.push({ courierStatus: params.courierStatus as never });
  if (params.settlement) conditions.push({ settlementStatus: params.settlement as never });
  if (params.channel) conditions.push({ channel: params.channel as never });
  if (params.customerName) conditions.push({ customerName: { contains: params.customerName, mode: 'insensitive' } });
  if (params.district) conditions.push({ deliveryDistrict: { contains: params.district, mode: 'insensitive' } });
  if (params.isExchange === 'yes') conditions.push({ isExchange: true });
  if (params.isExchange === 'no') conditions.push({ isExchange: false });
  if (params.courierProvider) conditions.push({ consignment: { provider: params.courierProvider } });
  if (params.paymentStatus === 'PENDING') conditions.push({ settlementStatus: { in: ['UNSETTLED', 'IN_PAYMENT'] } });
  if (params.paymentStatus === 'UNPAID') conditions.push({ settlementStatus: 'UNSETTLED' });
  if (params.paymentStatus === 'PAID') conditions.push({ settlementStatus: 'SETTLED' });
  if (params.product) {
    conditions.push({
      lines: {
        some: {
          OR: [{ productTitle: { contains: params.product, mode: 'insensitive' } }, { sku: { contains: params.product, mode: 'insensitive' } }, { variantLabel: { contains: params.product, mode: 'insensitive' } }],
        },
      },
    });
  }
  if (params.from) conditions.push({ orderDate: { gte: new Date(`${params.from}T00:00:00.000Z`) } });
  if (params.to) conditions.push({ orderDate: { lte: new Date(`${params.to}T23:59:59.999Z`) } });
  if (params.holdByDate || params.holdEnd) {
    const holdConditions: Prisma.OrderWhereInput[] = [
      { status: { in: ['ON_HOLD', 'PRE_ORDER'] } },
      { holdUntil: { not: null } },
    ];
    if (params.holdByDate) {
      if (!isCalendarDate(params.holdByDate)) throw new ValidationError('Use a valid YYYY-MM-DD date for Hold by date.');
      const start = parseBusinessDate(params.holdByDate);
      holdConditions.push({ holdUntil: { gte: start, lte: endOfBusinessDay(start) } });
    }
    if (params.holdEnd) holdConditions.push({ holdUntil: { lte: endOfBusinessDay(new Date()) } });
    conditions.push(...holdConditions);
  }
  if (params.preorderAvailability) conditions.push({ id: { in: await preOrderIdsByAvailability(params.preorderAvailability) } });
  if (params.q) {
    const digits = params.q.replace(/[^\d]/g, '');
    conditions.push({
      OR: [
        { code: { contains: params.q, mode: 'insensitive' } },
        { customerName: { contains: params.q, mode: 'insensitive' } },
        { customerPhone: { contains: params.q, mode: 'insensitive' } },
        { customerAltPhone: { contains: params.q, mode: 'insensitive' } },
        { consignment: { trackingCode: { contains: params.q, mode: 'insensitive' } } },
        ...(digits.length >= 3
          ? [{ customerPhone: { contains: digits, mode: 'insensitive' as const } }, { customerAltPhone: { contains: digits, mode: 'insensitive' as const } }, { consignment: { trackingCode: { contains: digits, mode: 'insensitive' as const } } }]
          : []),
      ],
    });
  }
  switch (params.flag) {
    case 'courier_sync':
      conditions.push({ courierSyncStatus: 'REQUIRED' });
      break;
    case 'courier_conflict':
      conditions.push({ courierStatus: 'UNKNOWN' });
      break;
    case 'exchange_not_received':
      conditions.push({ id: { in: await outstandingExchangeOrderIds() } });
      break;
    case 'return_pending':
      conditions.push({ lines: { some: { status: { in: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'] } } } });
      break;
    case 'delivery_attention':
      conditions.push({ attentionNeeded: true });
      break;
    default:
      break;
  }
  return conditions;
}

function exactMatchRank(row: OrderListRow, rawQuery: string): number {
  const query = rawQuery.trim();
  if (!query) return 99;
  const digits = query.replace(/[^\d]/g, '').replace(/^880/, '').replace(/^0?/, '0');
  const phoneMatch = (candidate: string | null) => {
    if (!candidate) return false;
    const value = candidate.replace(/[^\d]/g, '').replace(/^880/, '').replace(/^0?/, '0');
    return candidate === query || (digits.length >= 6 && value === digits);
  };
  if (row.code.toLowerCase() === query.toLowerCase()) return 0;
  if (phoneMatch(row.customerPhone) || phoneMatch(row.customerAltPhone)) return 1;
  if (row.consignment?.trackingCode && row.consignment.trackingCode.toLowerCase() === query.toLowerCase()) return 2;
  if (row.code.toLowerCase().includes(query.toLowerCase())) return 3;
  return 4;
}

export async function listOrders(params: OrderListFilters & { page: number; pageSize: number }) {
  const conditions = await orderListConditions(params, true);
  const where: Prisma.OrderWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: ORDER_LIST_SELECT,
    }),
    prisma.order.count({ where }),
  ]);
  const preOrders = rows.filter((row) => row.status === 'PRE_ORDER');
  const availabilityByStore = new Map<string, Map<string, { available: number }>>();
  await Promise.all([...new Set(preOrders.map((row) => row.store.id))].map(async (storeId) => {
    const ids = [...new Set(preOrders.filter((row) => row.store.id === storeId).flatMap((row) => row.lines.map((line) => line.stockItemId)))];
    availabilityByStore.set(storeId, await getAvailability(storeId, ids));
  }));
  const enrichedRows: OrderListRow[] = rows.map((row) => {
    if (row.status !== 'PRE_ORDER') return { ...row, preOrderAvailability: null };
    const availability = availabilityByStore.get(row.store.id);
    const covered = row.lines
      .filter((line) => line.status !== 'CANCELLED')
      .every((line) => {
        const own = line.status === 'PENDING' || line.status === 'CONFIRMED' ? line.quantity : 0;
        return (availability?.get(line.stockItemId)?.available ?? 0) + own >= line.quantity;
      });
    return { ...row, preOrderAvailability: covered ? 'AVAILABLE' : 'UNAVAILABLE' };
  });
  if (!params.q) return { rows: enrichedRows, total };
  const ranked = enrichedRows
    .map((row, index) => ({ row, index, rank: exactMatchRank(row, params.q!) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.row);
  return { rows: ranked, total };
}

export async function orderStatusCountsFor(params: OrderListFilters): Promise<Record<string, number>> {
  const where: Prisma.OrderWhereInput = { AND: await orderListConditions(params, false) };
  const groups = await prisma.order.groupBy({ by: ['status'], where, _count: { _all: true } });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}

export async function orderStatusCounts(storeId: string | null): Promise<Record<string, number>> {
  const groups = await prisma.order.groupBy({ by: ['status'], where: storeId ? { storeId } : {}, _count: { _all: true } });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}

/* -------------------------------------------------------------------------- */
/* Money                                                                       */
/* -------------------------------------------------------------------------- */

export async function recalculateOrderTotals(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      deliveryCharge: true,
      orderDiscountType: true,
      orderDiscountValue: true,
      lines: { where: { status: { not: 'CANCELLED' } }, select: { quantity: true, unitPrice: true, discountType: true, discountValue: true } },
    },
  });
  if (!order) return;
  const totals = priceOrder({
    lines: order.lines.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountType: (line.discountType as 'FIXED' | 'PERCENT' | null) ?? null,
      discountValue: line.discountValue,
    })),
    deliveryCharge: order.deliveryCharge,
    orderDiscountType: (order.orderDiscountType as 'FIXED' | 'PERCENT' | null) ?? null,
    orderDiscountValue: order.orderDiscountValue,
  });
  await tx.order.update({
    where: { id: orderId },
    data: {
      grossAmount: totals.grossAmount,
      lineDiscountTotal: totals.lineDiscountTotal,
      orderDiscountAmount: totals.orderDiscountAmount,
      customerCollectable: totals.customerCollectable,
    },
  });
  await recalculateOrderFinancials(tx, orderId);
}

export async function recordEcommerceOnlinePayment(
  user: SessionUser | null,
  input: { siteId: string; orderId: string; amount: string; provider: 'BKASH'; transactionId: string },
  transaction?: Tx,
): Promise<void> {
  const apply = async (tx: Tx) => {
    const order = await tx.order.findFirst({
      where: { id: input.orderId, ecommerceOrder: { siteId: input.siteId, paymentMethod: input.provider } },
      select: {
        id: true,
        code: true,
        status: true,
        customerCollectable: true,
        amountPaid: true,
        collectedAmount: true,
        ecommerceOrder: { select: { paymentStatus: true } },
      },
    });
    if (!order) throw new NotFoundError('Pending Ecommerce payment order');
    const paid = money(dec(input.amount));
    if (!paid.greaterThan(0) || !paid.equals(order.customerCollectable)) {
      throw new ValidationError('The verified online payment must exactly match the server-calculated order total.');
    }
    if (order.ecommerceOrder?.paymentStatus === 'PAID' || dec(order.amountPaid ?? 0).greaterThan(0)) {
      if (dec(order.amountPaid ?? 0).equals(paid) && dec(order.collectedAmount ?? 0).equals(paid)) return;
      throw new ConflictError('This Ecommerce order already has a different payment recorded.');
    }
    if (order.status === 'CANCELLED') throw new ConflictError('A cancelled order cannot receive an Ecommerce payment.');
    await tx.order.update({
      where: { id: order.id },
      data: { amountPaid: paid, collectedAmount: paid, version: { increment: 1 } },
    });
    await tx.ecommerceOrder.update({ where: { orderId: order.id }, data: { paymentStatus: 'PAID' } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ECOMMERCE_ONLINE_PAYMENT_CAPTURED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      reason: `${input.provider} payment verified server-side.`,
      beforeData: { amountPaid: order.amountPaid?.toString() ?? null, collectedAmount: order.collectedAmount?.toString() ?? null },
      afterData: { amountPaid: paid.toFixed(2), collectedAmount: paid.toFixed(2), provider: input.provider, transactionId: input.transactionId },
    });
    await recalculateOrderFinancials(tx, order.id);
  };

  if (transaction) await apply(transaction);
  else await withTransaction(apply);
}

export async function recordCollectedAmount(user: SessionUser, orderId: string, amount: string, note?: string | null): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, status: true, isExchange: true, customerCollectable: true, collectedAmount: true, refundedAmount: true },
    });
    if (!order) throw new NotFoundError('Order');
    assertOrderNotCancelledExchange(order);
    const collected = money(dec(amount));
    if (collected.greaterThan(order.customerCollectable)) {
      throw new DomainError(`Collected amount cannot exceed the customer collectable amount (${order.customerCollectable.toString()}).`, 'OVER_COLLECTION');
    }
    if (collected.lessThan(0)) throw new ValidationError('Collected amount cannot be negative.');
    await tx.order.update({ where: { id: orderId }, data: { collectedAmount: collected, version: { increment: 1 } } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_COLLECTED_UPDATED',
      entityType: 'Order',
      entityId: orderId,
      entityRef: order.code,
      reason: note ?? null,
      beforeData: { collected: order.collectedAmount?.toString() ?? null },
      afterData: { collected: collected.toString() },
    });
    await recalculateOrderFinancials(tx, orderId);
  });
}

/* -------------------------------------------------------------------------- */
/* Courier dimension                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Records a courier delivery report. The courier dimension never changes an
 * order or line status (§13); a mismatch only raises the attention flag.
 */
export async function applyCourierDeliveryPolicy(
  tx: Tx,
  orderId: string,
  courierStatus: 'DELIVERED' | 'PARTIAL_DELIVERED' | 'RETURNED',
  detail: { providerName: string; rawStatus: string; note?: string | null },
): Promise<void> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, code: true, storeId: true, status: true, attentionNeeded: true, version: true, lines: { select: { status: true } } },
  });
  if (!order) throw new NotFoundError('Order');

  const lineStatuses = order.lines.filter((line) => line.status !== 'CANCELLED').map((line) => line.status);
  const total = lineStatuses.length;
  const delivered = lineStatuses.filter((status) => status === 'DELIVERED').length;
  const outcomesMatch =
    courierStatus === 'DELIVERED' ? total > 0 && delivered === total
      : courierStatus === 'RETURNED' ? total > 0 && lineStatuses.every((status) => ['RETURNED', 'DAMAGED', 'LOST'].includes(status))
        : delivered > 0 && delivered < total;
  const needsReview = !outcomesMatch;
  const reason = needsReview
    ? `${detail.providerName} reports ${courierStatus.replaceAll('_', ' ').toLowerCase()}, but the recorded line outcomes do not match.${detail.note ? ` ${detail.note}` : ''}`
    : `${detail.providerName} reports ${courierStatus.replaceAll('_', ' ').toLowerCase()}; recorded quantity outcomes match.`;

  if (needsReview && !order.attentionNeeded) {
    const changed = await tx.order.updateMany({
      where: { id: order.id, attentionNeeded: false, version: order.version },
      data: {
        attentionNeeded: true,
        attentionNeededAt: new Date(),
        attentionNeededResolvedAt: null,
        attentionNeededResolvedById: null,
        attentionNeededResolution: null,
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1) throw new VersionConflictError('order');
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: 'false', toStatus: 'true', scope: 'ATTENTION', reason, actorName: detail.providerName, isSystem: true },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'DELIVERY_ATTENTION_RAISED', detail: reason, actorName: detail.providerName, isSystem: true },
    });
  }
  await tx.orderDeliveryLog.create({
    data: {
      orderId: order.id,
      event: 'COURIER_DELIVERY_REPORT',
      detail: `${detail.rawStatus}${detail.note ? ` · ${detail.note}` : ''}`.slice(0, 1000),
      actorName: detail.providerName,
      isSystem: true,
    },
  });
  await recordActivity(tx, null, {
    module: 'orders',
    action: 'COURIER_DELIVERY_REPORT',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    afterData: { courierStatus, lineOutcomesChanged: false, attentionNeeded: needsReview },
  });
}

/** Applies a courier status without ever touching the order or line status. */
export async function setCourierStatusFromProvider(
  tx: Tx,
  orderId: string,
  courierStatus: CourierStatus,
  detail: { note?: string | null; actorName?: string; isSystem?: boolean; trackingCode?: string | null; consignmentStatus?: string | null },
): Promise<{ changed: boolean; needsSync: boolean }> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, code: true, courierStatus: true, status: true } });
  if (!order) throw new NotFoundError('Order');
  const changed = order.courierStatus !== courierStatus;
  const courierFinal = ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED'].includes(courierStatus);
  const statusMatches =
    (courierStatus === 'DELIVERED' && order.status === 'DELIVERED') ||
    (courierStatus === 'PARTIAL_DELIVERED' && order.status === 'PARTIALLY_DELIVERED') ||
    (courierStatus === 'RETURNED' && ['RETURNED', 'DAMAGED', 'PARTIALLY_DELIVERED'].includes(order.status)) ||
    (courierStatus === 'CANCELLED' && order.status === 'CANCELLED');
  const needsSync = changed && courierFinal && !statusMatches;
  await tx.order.update({
    where: { id: orderId },
    data: {
      courierStatus,
      ...(changed ? { courierSyncStatus: needsSync ? 'REQUIRED' : 'OK' } : {}),
      version: { increment: 1 },
    },
  });
  if (changed) {
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.courierStatus,
        toStatus: String(courierStatus),
        scope: 'COURIER',
        reason: detail.note ?? null,
        actorName: detail.actorName ?? 'Courier',
        isSystem: detail.isSystem ?? true,
      },
    });
    await tx.orderDeliveryLog.create({
      data: {
        orderId,
        event: `COURIER_${courierStatus}`,
        detail: detail.note ?? null,
        actorName: detail.actorName ?? 'Courier',
        isSystem: detail.isSystem ?? true,
      },
    });
    await enqueueEcommerceTrackingEvent(tx, order.id, `courier.${courierStatus.toLowerCase()}`);
  }
  return { changed, needsSync };
}

/* -------------------------------------------------------------------------- */
/* Attention & deletion                                                        */
/* -------------------------------------------------------------------------- */

export async function resolveDeliveryAttention(user: SessionUser, orderId: string, reason: string): Promise<void> {
  if (reason.trim().length < 5) throw new ValidationError('A resolution reason of at least 5 characters is required.', { reason: ['Required'] });
  if (!user.isAdministrator && !canResolveDeliveryAttention(user.permissions)) {
    throw new ForbiddenError('You need delivery or return permissions to resolve this attention flag.');
  }
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, storeId: true, status: true, isExchange: true, attentionNeeded: true, courierStatus: true, version: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    assertOrderNotCancelledExchange(order);
    if (!order.attentionNeeded) return;

    /*
     * A dispatched order keeps its un-invoiced lines at `Dispatched` until an
     * outcome is recorded, so those are the quantities the courier's report has
     * not accounted for yet (§3.3.5, §4).
     */
    const unresolved = await tx.orderLine.count({
      where: { orderId: order.id, status: { in: IN_FLIGHT_LINE_STATUSES } },
    });
    if (unresolved > 0 && ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'].includes(order.courierStatus)) {
      throw new DomainError(
        `Record the outcome for all dispatched quantities before resolving this attention flag (${unresolved} line(s) still without an outcome).`,
        'DELIVERY_OUTCOMES_OUTSTANDING',
      );
    }
    const outstandingLinks = await tx.exchangeLink.count({ where: { originalOrderId: order.id, status: 'PROCESSING' } });
    if (outstandingLinks > 0) {
      throw new DomainError('Receive the linked exchange goods before clearing this flag.', 'LINKED_RECEIPTS_OUTSTANDING');
    }

    const resolvedAt = new Date();
    const changed = await tx.order.updateMany({
      where: { id: order.id, attentionNeeded: true, version: order.version },
      data: {
        attentionNeeded: false,
        attentionNeededResolvedAt: resolvedAt,
        attentionNeededResolvedById: user.id,
        attentionNeededResolution: reason,
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1) throw new ConflictError('This delivery attention flag was resolved by another staff member.');
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: 'true', toStatus: 'false', scope: 'ATTENTION', reason, actorId: user.id, actorName: user.name, isSystem: false },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'DELIVERY_ATTENTION_RESOLVED', detail: reason, actorId: user.id, actorName: user.name, isSystem: false },
    });
    await recordActivity(tx, user, {
      module: 'orders', action: 'DELIVERY_ATTENTION_RESOLVED', entityType: 'Order', entityId: order.id,
      entityRef: order.code, storeId: order.storeId, reason,
      beforeData: { attentionNeeded: true }, afterData: { attentionNeeded: false },
    });
    await resolveNotificationTx(tx, 'COURIER_DELIVERY_ATTENTION', order.id);
  });
}

/**
 * Splits a pre-dispatch line into two rows (thin wrapper over the shared splitter).
 * Kept for the returns/exchange flows that need to isolate a quantity first.
 */
export async function splitOrderLine(tx: Tx, input: { lineId: string; quantity: number; status: OrderLineStatus; label?: string }) {
  return splitLineTx(tx, { lineId: input.lineId, quantity: input.quantity, status: input.status, label: input.label });
}

export async function rederiveOrderStatus(tx: Tx, orderId: string, options: { user?: SessionUser | null; reason: string }) {
  const result = await rederiveOrderStatusTx(tx, orderId, { user: options.user ?? null, reason: options.reason });
  if (result) await recalculateOrderFinancials(tx, orderId);
  return result;
}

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
        customerCollectable: true,
        collectedAmount: true,
        consignment: { select: { id: true } },
        exchangeLinksAsNew: { select: { id: true, status: true } },
        _count: { select: { refunds: true, returnEntries: true, paymentAssociations: true, exchangeLinks: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order’s store.');
    if (order.status !== 'CANCELLED') throw new DomainError('Only a cancelled order can be deleted. Cancel it first.', 'NOT_CANCELLED');
    if (order.isExchange && !user.isAdministrator) {
      throw new ForbiddenError('Only an administrator can delete a cancelled exchange order.');
    }
    const collected = dec(order.collectedAmount ?? 0);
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
      beforeData: { code: order.code, customer: order.customerName, customerId: order.customerId, collectable: order.customerCollectable.toString() },
    });
    return { originalOrderId: order.isExchange ? order.originalOrderId : null };
  });
}

export { ORDER_LIST_SELECT };
export type { OrderListRow as OrderListRecord };
export { rowTotalUnits };

function rowTotalUnits(row: OrderListRow): number {
  return row.lines.reduce((total, line) => total + line.quantity, 0);
}
