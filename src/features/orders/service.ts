import 'server-only';

import { Prisma } from '@prisma/client';
import type { CourierStatus, OrderInternalStatus, OrderLineStatus, PrismaClient } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { availableOf, lockStockBalances, withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { raiseNotificationTx, resolveNotificationTx } from '@/lib/notifications';
import { dec, money } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { normalizePhone } from '@/lib/validation/phone';
import { canonicalDistrict } from '@/lib/geo/bd-locations';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { priceOrder } from '@/features/orders/pricing';
import {
  canTransitionInternal,
  canTransitionLine,
  deriveOrderStatusFromLines,
  statusHoldsReservation,
} from '@/features/orders/status';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { hasOrderStatusOverride } from '@/lib/permissions';
import type { CreateOrderInput, UpdateOrderInput } from '@/features/orders/schemas';
import { normalizeDeliveryLocation } from '@/features/orders/schemas';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';

/**
 * Order lifecycle service.
 *
 * Stock contract:
 *   - Creating an order in a reservation-holding status reserves `available`
 *     stock (on-hand stays untouched).
 *   - Confirming/dispatching does NOT move stock again; dispatch consumes the
 *     reservation and records the SALE movement (on-hand down, reserved down).
 *   - Cancelling releases any reservation still held.
 *   - Status changes never touch the courier or settlement dimensions.
 *
 * Every entry point locks stock balances in a stable order inside the same
 * transaction that writes the status history and ledger rows.
 */

const ORDER_LIST_SELECT = {
  id: true,
  code: true,
  channel: true,
  internalStatus: true,
  stockReservationHeld: true,
  courierStatus: true,
  settlementStatus: true,
  customerName: true,
  customerPhone: true,
  customerAltPhone: true,
  customerCollectable: true,
  collectedAmount: true,
  orderDate: true,
  createdAt: true,
  dispatchedAt: true,
  isExchange: true,
  originalOrderId: true,
  attentionNeeded: true,
  exchangeLinks: { select: { quantity: true, status: true, exchangeOrderId: true, goodsReceivedQuantity: true, goodsReceivedAt: true } },
  exchangeLinksAsNew: { select: { quantity: true, status: true, exchangeOrderId: true, goodsReceivedQuantity: true, goodsReceivedAt: true } },
  courierSyncStatus: true,
  consignment: { select: { consignmentId: true, trackingCode: true, provider: true, submittedAt: true } },
  /*
   * Where the parcel goes. The district and thana are what a courier asks for
   * first, and they were only visible after opening the order.
   */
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
      restockedQuantity: true,
      damagedQuantity: true,
      exchangedQuantity: true,
      inspectionStatus: true,
      pendingInspectionQuantity: true,
      // Photos make an expanded row readable without opening the order.
      stockItem: { select: { imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
  /*
   * Enough history for the expanded row: the two most recent status moves and
   * the current consignment. The full audit trail stays on the detail page —
   * pulling every event for every row would make the list do the detail page's
   * job.
   */
  statusHistory: { orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, fromStatus: true, toStatus: true, scope: true, createdAt: true, actorName: true } },
  deliveries: { orderBy: { createdAt: 'desc' }, take: 2, select: { id: true, event: true, detail: true, createdAt: true, actorName: true } },
} satisfies Prisma.OrderSelect;

export type OrderListRow = Prisma.OrderGetPayload<{ select: typeof ORDER_LIST_SELECT }> & {
  preOrderAvailability: 'AVAILABLE' | 'UNAVAILABLE' | null;
};

const LINE_STATUSES: OrderLineStatus[] = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED', 'CANCELLED'];
const STOCK_ACTIVE_LINE_STATUSES: OrderLineStatus[] = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'];
const DERIVABLE_ORDER_STATUSES: OrderInternalStatus[] = [
  'DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED',
  'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED',
];

function lineMirrorStatus(status: OrderInternalStatus): OrderLineStatus {
  return LINE_STATUSES.includes(status as OrderLineStatus) ? (status as OrderLineStatus) : 'PENDING';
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

function reservationMovements(
  lines: Array<{ stockItemId: string; quantity: number }>,
  storeId: string,
  direction: 1 | -1,
  reference: { id: string; code: string },
) {
  return lines.map((line) => ({
    stockItemId: line.stockItemId,
    storeId,
    bucket: 'SELLABLE' as const,
    quantity: direction * line.quantity,
    type: (direction > 0 ? 'RESERVATION' : 'RESERVATION_RELEASE') as 'RESERVATION' | 'RESERVATION_RELEASE',
    referenceType: 'Order',
    referenceId: reference.id,
    referenceNumber: reference.code,
  }));
}

/**
 * Keep a linked customer's default address in step with the order that was just
 * taken against it.
 *
 * Rules, so this stays a convenience and never a surprise:
 *  - Nothing is written when the name, line, district and upazila already match
 *    the current default address (the common case: the panel refilled it).
 *  - A district/upazila correction on the same address line updates the
 *    default address in place — the customer is telling us where they are, and
 *    the next order should not have to ask again.
 *  - A genuinely different address line is different drop point, so it becomes
 *    a new default address instead of overwriting; the old one keeps the
 *    history of deliveries that actually went there.
 *
 * The order itself always keeps its own snapshot; this never touches past
 * orders, and the activity log records the change against the customer.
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
  const sameDistrict = (current?.district ?? '') === district;
  const sameUpazila = (current?.upazila ?? null) === upazila;

  if (current && sameLine && sameDistrict && sameUpazila) return;

  if (current && sameLine) {
    // Same drop point, corrected district/upazila: update it in place.
    await tx.customerAddress.update({
      where: { id: current.id },
      data: { district, upazila },
    });
    return;
  }

  // A different address: keep the old one for history and make this the default.
  await tx.customerAddress.updateMany({ where: { customerId, isDefault: true }, data: { isDefault: false } });
  await tx.customerAddress.create({ data: { customerId, addressLine: line, district, upazila, isDefault: true } });
}

/** Creates the order, resolves/creates the customer, reserves stock. */
/**
 * What a channel genuinely needs before an order can be saved.
 *
 * An in-store sale is a handover at the counter: staff may not have a name, and
 * asking for a phone number holds up the queue. Everything that ships needs a
 * recipient, a number to call and an address the courier can find. This is
 * enforced here rather than in the schema because it depends on the channel.
 */
function requireChannelDetails(input: { channel: string; customerName: string; customerPhone: string; deliveryAddress: string; deliveryDistrict: string }) {
  if (input.channel === 'IN_STORE') return;
  const missing: Record<string, string[]> = {};
  if (input.customerName.trim().length < 2) missing.customerName = ['Enter the customer name'];
  if (!input.customerPhone.trim()) missing.customerPhone = ['Enter the mobile number'];
  if (input.deliveryAddress.trim().length < 3) missing.deliveryAddress = ['Enter the delivery address'];
  if (input.deliveryDistrict.trim().length < 2) missing.deliveryDistrict = ['Choose the district'];
  if (Object.keys(missing).length > 0) throw new ValidationError('Add the customer and delivery details for this channel.', missing);
}


/**
 * Which lines of a create request ask for more than the store actually has.
 *
 * Used at creation only, to decide whether the order is a pre-order. It reads the
 * balances without taking them, because the authoritative reservation happens
 * moments later inside the same transaction.
 */
async function stockShortForCreate(
  tx: Tx,
  storeId: string,
  lines: Array<{ stockItemId: string; quantity: number }>,
): Promise<number> {
  if (lines.length === 0) return 0;
  // Lock balances before deciding whether this is a pre-order. A concurrent
  // order cannot make two checkouts both promise the same last unit as Pending.
  const balances = await lockStockBalances(tx, lines.map((line) => ({ stockItemId: line.stockItemId, storeId })));
  return lines.filter((line) => {
    const balance = balances.get(`${line.stockItemId}:${storeId}`);
    return line.quantity > (balance ? availableOf(balance) : 0);
  }).length;
}

export async function createOrder(user: SessionUser, rawInput: CreateOrderInput, transaction?: Tx): Promise<{ id: string; code: string }> {
  requireChannelDetails(rawInput);
  // Official district spelling, and an upazila only when it belongs to it.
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
        product: { select: { title: true, productType: true, purchaseCost: true } },
        variant: { select: { purchaseCost: true, attributes: { select: { attributeValue: { select: { value: true } } } } } },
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
      // The order carries its own address snapshot, but the profile is what the
      // *next* order starts from — so a corrected district/upazila has to land
      // there too, or the customer is asked for it again every time.
      else await syncCustomerAddress(tx, customerId, input);
    }
    if (!customerId && input.saveCustomer) {
      /*
       * One phone, one profile. "Save this customer" used to always insert a new
       * customer, so a person who ordered twice under the same number ended up
       * with their addresses split across duplicate profiles — and because
       * profiles are never merged automatically, that split was permanent.
       * If the number already has a profile, the order joins it and the new
       * address is appended to it instead.
       */
      const existingProfile = await tx.customer.findFirst({
        where: { primaryPhone: phone },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (existingProfile) {
        customerId = existingProfile.id;
        await syncCustomerAddress(tx, existingProfile.id, input);
      }
    }
    if (!customerId && input.saveCustomer) {
      const customerCode = await nextDocumentNumber(tx, 'CUSTOMER');
      const created = await tx.customer.create({
        data: {
          code: customerCode,
          name: input.customerName,
          primaryPhone: phone,
          altPhone: input.customerAltPhone,
          addresses: {
            create: {
              addressLine: input.deliveryAddress,
              district: input.deliveryDistrict,
              upazila: input.deliveryUpazila,
              isDefault: true,
            },
          },
        },
        select: { id: true },
      });
      customerId = created.id;
    }

    /*
     * What status the order opens in.
     *
     * Staff may choose On hold or Pre-order for an order that ships — the two
     * reasons an order legitimately sits before anyone promises a delivery date.
     * A counter sale cannot: the goods leave with the customer, so there is
     * nothing to hold and nothing to await (it starts DELIVERED below).
     *
     * An order that is already short of stock is a pre-order whether or not that
     * was chosen, and it says so rather than quietly pretending otherwise.
     * Choosing PENDING keeps the old behaviour of auto-detecting that.
     */
    // Checked before it is nulled out: a client must not be able to slip a hold
    // onto a counter sale by sending a status the UI would never offer.
    if (input.channel === 'IN_STORE' && (input.initialStatus === 'PRE_ORDER' || input.initialStatus === 'ON_HOLD')) {
      throw new ValidationError('A counter sale cannot be a pre-order or on hold — the goods leave with the customer.', {
        initialStatus: ['Not available for an in-store sale'],
      });
    }
    const chosenStatus = input.channel === 'IN_STORE' ? null : (input.initialStatus ?? null);
    const shortOfStock = await stockShortForCreate(tx, input.storeId, input.lines);
    // A shortage always wins over the requested starting status. In particular,
    // an explicit On Hold cannot turn an unfulfillable order into Pending.
    const resolvedStatus: OrderInternalStatus = shortOfStock > 0
      ? 'PRE_ORDER'
      : chosenStatus ?? 'PENDING';

    const order = await tx.order.create({
      data: {
        code,
        channel: input.channel,
        storeId: input.storeId,
        orderDate: input.orderDate ? parseBusinessDate(input.orderDate) : new Date(),
        internalStatus: resolvedStatus,
        stockReservationHeld: input.channel !== 'IN_STORE' && statusHoldsReservation(resolvedStatus),
        courierStatus: 'NOT_BOOKED',
        settlementStatus: 'UNSETTLED',
        customerId,
        customerName: input.customerName,
        customerPhone: phone,
        customerAltPhone: input.customerAltPhone,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        internalNote: input.internalNote,
        courierNote: ('channel' in input && input.channel === 'IN_STORE' ? null : input.courierNote) ?? null,
        grossAmount: totals.grossAmount,
        lineDiscountTotal: totals.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: totals.orderDiscountAmount,
        deliveryCharge: totals.deliveryCharge,
        customerCollectable: totals.customerCollectable,
        amountPaid: input.amountPaid ? dec(input.amountPaid) : null,
        collectedAmount: input.amountPaid ? dec(input.amountPaid) : dec(0),
        isPriceOverridden: input.lines.some((line) => line.discountType === 'FIXED' && dec(line.discountValue ?? 0).greaterThan(0)),
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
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
              /*
               * Lines mirror the header at creation, so nothing shows a line
               * pending underneath an order that is already a pre-order. A
               * counter sale is the exception: it is delivered a few lines
               * later, and saying PENDING in between would be a lie even if it
               * is only visible to the history.
               */
              status: input.channel === 'IN_STORE' ? 'DELIVERED' : resolvedStatus,
              productCostSnapshot: item.variant?.purchaseCost ?? item.product.purchaseCost ?? null,
              costSnapshotAt: new Date(),
            };
          }),
        },
      },
      select: { id: true, code: true },
    });

    // Spec 7.4 F: an in-store sale is handed over the counter, so it starts
    // Delivered — paid in full, stock deducted now, no reservation involved.
    const inStore = input.channel === 'IN_STORE';
    if (inStore) {
      await applyStockMovements(
        tx,
        input.lines.map((line) => ({
          stockItemId: line.stockItemId,
          storeId: input.storeId,
          bucket: 'SELLABLE' as const,
          quantity: -line.quantity,
          type: 'SALE' as const,
          referenceType: 'Order',
          referenceId: order.id,
          referenceNumber: order.code,
          reason: 'In-store sale',
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: order.code },
      );
      await tx.order.update({
        where: { id: order.id },
        data: {
          internalStatus: 'DELIVERED',
          // Walk-in sales are settled at the counter: the customer paid the
          // full collectable, so amount paid and collected are both that total.
          amountPaid: totals.customerCollectable,
          collectedAmount: totals.customerCollectable,
          settlementStatus: 'SETTLED',
          confirmedAt: new Date(),
          deliveredAt: new Date(),
        },
      });
      await tx.orderLine.updateMany({ where: { orderId: order.id }, data: { status: 'DELIVERED' } });
      await writeStatusHistory(tx, { orderId: order.id, from: null, to: 'DELIVERED', scope: 'ORDER', user, reason: 'In-store sale, paid and handed over' });
    } else {
      // Pre-orders are demand only: they do not reserve stock while waiting.
      // Pending, On Hold, Confirmed and Ready orders reserve their full quantity.
      if (statusHoldsReservation(resolvedStatus)) {
        await applyStockMovements(
          tx,
          reservationMovements(input.lines, input.storeId, 1, order),
          { actorId: user.id, actorName: user.name, referenceLabel: order.code },
        );
      }
      if (resolvedStatus === 'PRE_ORDER' && chosenStatus !== 'PRE_ORDER') {
        await writeStatusHistory(tx, {
          orderId: order.id,
          from: null,
          to: 'PRE_ORDER',
          scope: 'ORDER',
          user,
          reason: `Opened as a pre-order: ${shortOfStock} line(s) exceed available stock`,
        });
      } else if (resolvedStatus !== 'PENDING') {
        await writeStatusHistory(tx, {
          orderId: order.id,
          from: null,
          to: resolvedStatus,
          scope: 'ORDER',
          user,
          reason: chosenStatus === 'ON_HOLD' ? 'Created on hold' : 'Created as a pre-order',
        });
      } else {
        await writeStatusHistory(tx, { orderId: order.id, from: null, to: 'PENDING', scope: 'ORDER', user });
      }
    }
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_CREATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: input.storeId,
      afterData: {
        collectable: totals.customerCollectable.toString(),
        lines: input.lines.length,
        overriddenPrices: input.lines.filter((line) => line.discountType).length,
      },
    });
    await recalculateOrderProfitLoss(tx, order.id);
    return order;
  };
  return transaction ? create(transaction) : withTransaction(create);
}

/**
 * Edits an order before dispatch. Stock differences are applied as reservation
 * deltas inside the transaction; disallowed after dispatch without the admin
 * `orders.edit_after_dispatch` permission.
 */
/**
 * Who may rewrite an order. Pending and Confirmed orders are everyday work, so
 * anyone who can take an order (orders.create) may correct them. Every later
 * status has already reserved, dispatched or settled stock and money, so only a
 * full administrator may touch it. The per-field rules below still apply on top.
 */
/**
 * Statuses an ordinary order editor may rewrite (spec 7.7). Everything else is
 * past the point where stock or money has moved, so it needs
 * `orders.edit_after_dispatch`.
 */
const STAFF_EDITABLE_STATUSES = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'] as const;

export async function assertOrderEditable(user: SessionUser, orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      storeId: true,
      internalStatus: true,
      courierStatus: true,
      settlementStatus: true,
      consignment: { select: { id: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  if (!user.isAdministrator && !user.permissions.has('orders.edit')) {
    throw new ForbiddenError('You need the "orders.edit" permission to change this order.');
  }
  const afterDispatchRestricted =
    !(STAFF_EDITABLE_STATUSES as readonly string[]).includes(order.internalStatus) ||
    order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment) ||
    order.settlementStatus === 'SETTLED';
  if (!afterDispatchRestricted || user.isAdministrator || user.permissions.has('orders.edit_after_dispatch')) return;
  throw new DomainError(
    `A ${order.internalStatus.replaceAll('_', ' ').toLowerCase()} order or courier-booked order can only be edited with the "orders.edit_after_dispatch" permission.`,
    'EDIT_REQUIRES_ADMIN',
  );
}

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
        internalStatus: true,
        stockReservationHeld: true,
        courierStatus: true,
        settlementStatus: true,
        customerId: true,
        lines: {
          select: {
            id: true, stockItemId: true, quantity: true, status: true, productTitle: true, variantLabel: true,
            sku: true, imageUrl: true, productType: true, listPrice: true, unitPrice: true, isPriceOverridden: true,
            discountType: true, discountValue: true, lineDiscount: true, lineTotal: true, productCostSnapshot: true, costSnapshotAt: true,
            returnedQuantity: true, restockedQuantity: true, damagedQuantity: true, exchangedQuantity: true,
            returnEntries: { select: { id: true } }, exchangeLinks: { select: { id: true } }, refunds: { select: { id: true } },
          },
        },
        consignment: { select: { id: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (order.version !== input.expectedVersion) throw new VersionConflictError('order');
    const dispatchLocked = !(STAFF_EDITABLE_STATUSES as readonly string[]).includes(order.internalStatus);
    // Dispatch is the point where stock has physically left: the reservation was
    // consumed and on-hand reduced. Rewriting the order after that would desync
    // the ledger, so it needs an explicit permission — with or without a courier
    // consignment (orders can be dispatched by hand).
    if (dispatchLocked && !canEditAfterDispatch) {
      throw new DomainError(
        'This order has already been dispatched. Editing requires the "orders.edit_after_dispatch" permission.',
        'EDIT_AFTER_DISPATCH',
      );
    }
    if (order.consignment && !canEditAfterDispatch) {
      throw new DomainError('This order has been sent to the courier. Editing requires the "orders.edit_after_dispatch" permission.', 'EDIT_AFTER_DISPATCH');
    }
    if (order.settlementStatus === 'SETTLED' && !canEditAfterDispatch) {
      throw new DomainError('Settled orders cannot be edited.', 'SETTLED_LOCKED');
    }
    if ((dispatchLocked || order.courierStatus !== 'NOT_BOOKED' || order.consignment || order.settlementStatus === 'SETTLED') && (input.reason?.trim().length ?? 0) < 5) {
      throw new ValidationError('An edit after dispatch, courier booking, or settlement requires a reason of at least 5 characters.', { reason: ['Required'] });
    }

    const existingByStockItem = new Map(order.lines.map((line) => [line.stockItemId, line]));
    const requestedIds = input.lines.map((line) => line.stockItemId);
    if (new Set(requestedIds).size !== requestedIds.length) throw new ValidationError('Duplicate items on the order.', { lines: ['Duplicate item'] });

    const totals = priceOrder(input);
    const items = await tx.stockItem.findMany({
      where: { id: { in: requestedIds } },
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
        product: { select: { title: true, productType: true, purchaseCost: true } },
        variant: { select: { purchaseCost: true, attributes: { select: { attributeValue: { select: { value: true } } } } } },
      },
    });
    if (items.length !== requestedIds.length) throw new ValidationError('One or more items are no longer available.');

    const hasCourierStatus = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
    const editableLineStatuses = new Set<OrderLineStatus>(['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED']);
    const lineGroups = new Map<string, typeof order.lines>();
    for (const line of order.lines) lineGroups.set(line.stockItemId, [...(lineGroups.get(line.stockItemId) ?? []), line]);
    const requestedByStockItem = new Map(input.lines.map((line) => [line.stockItemId, line]));
    const allStockIds = new Set([...lineGroups.keys(), ...requestedByStockItem.keys()]);
    const sameAmount = (left: unknown, right: unknown) => {
      if (left === null || left === undefined || left === '') return right === null || right === undefined || right === '';
      if (right === null || right === undefined || right === '') return false;
      return dec(left as string | number).equals(dec(right as string | number));
    };
    const lineItemsChanged = [...allStockIds].some((stockItemId) => {
      const group = lineGroups.get(stockItemId) ?? [];
      const requested = requestedByStockItem.get(stockItemId);
      const quantity = group.reduce((sum, line) => sum + line.quantity, 0);
      if (!requested || requested.quantity !== quantity) return true;
      if (group.length === 0) return true;
      const type = group[0]!.discountType;
      const currentDiscount = type === 'PERCENT'
        ? group[0]!.discountValue
        : type === 'FIXED'
          ? group.reduce((sum, line) => sum.plus(dec(line.discountValue ?? 0)), dec(0))
          : null;
      return group.some((line) => line.discountType !== type || !dec(line.unitPrice).equals(dec(requested.unitPrice))) ||
        (requested.discountType ?? null) !== (type as 'FIXED' | 'PERCENT' | null) ||
        !sameAmount(currentDiscount, requested.discountValue ?? null);
    });

    // A courier booking is not rewritten by an internal line correction. Admin
    // edits reconcile reservations before dispatch or stock movements after it;
    // outcome/history rows are retained and can never be edited out of existence.
    if (hasCourierStatus || dispatchLocked) {
      if (lineItemsChanged && hasCourierStatus && !user.isAdministrator) {
        throw new ForbiddenError('Only an administrator may edit line items after a courier status exists.');
      }
      if (lineItemsChanged && !hasCourierStatus && !canEditAfterDispatch) {
        throw new DomainError('This dispatched order requires orders.edit_after_dispatch to change line items.', 'EDIT_AFTER_DISPATCH');
      }
      if (lineItemsChanged && hasCourierStatus && (input.reason?.trim().length ?? 0) < 5) {
        throw new ValidationError('A line-item edit after courier booking requires a reason of at least 5 characters.', { reason: ['Required'] });
      }

      const isHistorical = (line: (typeof order.lines)[number]) =>
        !editableLineStatuses.has(line.status) || line.returnEntries.length > 0 || line.exchangeLinks.length > 0 || line.refunds.length > 0 ||
        line.returnedQuantity > 0 || line.restockedQuantity > 0 || line.damagedQuantity > 0 || line.exchangedQuantity > 0;
      const historyQuantityByStock = new Map<string, number>();
      for (const line of order.lines) {
        if (isHistorical(line)) historyQuantityByStock.set(line.stockItemId, (historyQuantityByStock.get(line.stockItemId) ?? 0) + line.quantity);
      }
      for (const stockItemId of allStockIds) {
        const requested = requestedByStockItem.get(stockItemId);
        const historyQuantity = historyQuantityByStock.get(stockItemId) ?? 0;
        if ((requested?.quantity ?? 0) < historyQuantity) {
          const historicalLines = (lineGroups.get(stockItemId) ?? []).filter(isHistorical);
          throw new DomainError(
            `${historicalLines[0]?.productTitle ?? 'This item'} has ${historyQuantity} unit(s) with delivery, return, damage, exchange or refund history and cannot be reduced below that quantity.`,
            'OUTCOME_QUANTITY_LOCKED',
          );
        }
      }
      for (const stockItemId of historyQuantityByStock.keys()) {
        const requested = requestedByStockItem.get(stockItemId);
        const historicalLines = (lineGroups.get(stockItemId) ?? []).filter(isHistorical);
        if (!requested || historicalLines.some((line) =>
          !dec(line.unitPrice).equals(dec(requested.unitPrice)) ||
          line.discountType !== (requested.discountType ?? null),
        )) {
          throw new DomainError('Prices and discounts on quantities with delivery, return, damage, exchange or refund history cannot be changed.', 'HISTORICAL_LINE_LOCKED');
        }
        const historicalFixedDiscount = historicalLines
          .filter((line) => line.discountType === 'FIXED')
          .reduce((sum, line) => sum.plus(dec(line.discountValue ?? 0)), dec(0));
        if (requested.discountType === 'FIXED' && dec(requested.discountValue ?? 0).lessThan(historicalFixedDiscount)) {
          throw new DomainError('The discount cannot be reduced below the amount already allocated to historical quantities.', 'HISTORICAL_LINE_LOCKED');
        }
      }

      const requestedItemById = new Map(items.map((item) => [item.id, item]));
      const pricingRows: Array<{
        stockItemId: string;
        quantity: number;
        unitPrice: string;
        discountType: 'FIXED' | 'PERCENT' | null;
        discountValue: string | null;
        historicalLine?: (typeof order.lines)[number];
        item?: (typeof items)[number];
        editableQuantity?: number;
      }> = [];
      for (const line of order.lines.filter(isHistorical)) {
        pricingRows.push({
          stockItemId: line.stockItemId, quantity: line.quantity, unitPrice: line.unitPrice.toString(),
          discountType: (line.discountType as 'FIXED' | 'PERCENT' | null) ?? null,
          discountValue: line.discountValue?.toString() ?? null, historicalLine: line,
        });
      }
      for (const [stockItemId, requested] of requestedByStockItem) {
        const group = lineGroups.get(stockItemId) ?? [];
        const history = group.filter(isHistorical);
        const historyQuantity = history.reduce((sum, line) => sum + line.quantity, 0);
        const editableQuantity = requested.quantity - historyQuantity;
        if (editableQuantity <= 0) continue;
        const historicalFixedDiscount = history.filter((line) => line.discountType === 'FIXED')
          .reduce((sum, line) => sum.plus(dec(line.discountValue ?? 0)), dec(0));
        const editableDiscountValue = requested.discountType === 'FIXED'
          ? dec(requested.discountValue ?? 0).minus(historicalFixedDiscount).toString()
          : requested.discountValue ?? null;
        pricingRows.push({
          stockItemId, quantity: editableQuantity, unitPrice: requested.unitPrice,
          discountType: requested.discountType ?? null, discountValue: editableDiscountValue,
          item: requestedItemById.get(stockItemId), editableQuantity,
        });
      }
      const reconciledTotals = priceOrder({
        lines: pricingRows.map((row) => ({ quantity: row.quantity, unitPrice: row.unitPrice, discountType: row.discountType, discountValue: row.discountValue })),
        deliveryCharge: input.deliveryCharge,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ?? null,
      });

      const holdsReservation = order.stockReservationHeld ?? statusHoldsReservation(order.internalStatus);
      const currentQuantityByStock = new Map<string, number>();
      for (const line of order.lines) currentQuantityByStock.set(line.stockItemId, (currentQuantityByStock.get(line.stockItemId) ?? 0) + line.quantity);
      const inventoryDeltas = [...allStockIds].map((stockItemId) => ({
        stockItemId,
        quantity: (requestedByStockItem.get(stockItemId)?.quantity ?? 0) - (currentQuantityByStock.get(stockItemId) ?? 0),
      })).filter((change) => change.quantity !== 0);
      if (holdsReservation) {
        const increases = inventoryDeltas.filter((change) => change.quantity > 0);
        const decreases = inventoryDeltas.filter((change) => change.quantity < 0);
        if (increases.length > 0) await applyStockMovements(tx, reservationMovements(increases, order.storeId, 1, order), { actorId: user.id, actorName: user.name, referenceLabel: order.code });
        if (decreases.length > 0) await applyStockMovements(tx, reservationMovements(decreases.map((change) => ({ ...change, quantity: Math.abs(change.quantity) })), order.storeId, -1, order), { actorId: user.id, actorName: user.name, referenceLabel: order.code });
      } else if (inventoryDeltas.length > 0) {
        await applyStockMovements(tx, inventoryDeltas.map((change) => ({
          stockItemId: change.stockItemId,
          storeId: order.storeId,
          bucket: 'SELLABLE' as const,
          quantity: change.quantity > 0 ? -change.quantity : Math.abs(change.quantity),
          type: change.quantity > 0 ? 'SALE' as const : 'SALE_RETURN' as const,
          referenceType: 'Order',
          referenceId: order.id,
          referenceNumber: order.code,
          reason: input.reason ?? 'Administrator corrected dispatched order quantities',
          note: change.quantity > 0 ? 'Additional quantity recorded after courier booking' : 'Quantity returned to sellable inventory after order correction',
        })), { actorId: user.id, actorName: user.name, referenceLabel: order.code });
      }

      const pricingIndexByLineId = new Map<string, number>();
      const pricingIndexByStockItem = new Map<string, number>();
      pricingRows.forEach((row, index) => {
        if (row.historicalLine) pricingIndexByLineId.set(row.historicalLine.id, index);
        else pricingIndexByStockItem.set(row.stockItemId, index);
      });
      for (const line of order.lines.filter(isHistorical)) {
        const index = pricingIndexByLineId.get(line.id)!;
        const priced = reconciledTotals.lines[index]!;
        await tx.orderLine.update({ where: { id: line.id }, data: { lineDiscount: priced.lineDiscount, lineTotal: priced.lineTotal } });
      }
      let position = order.lines.length;
      for (const stockItemId of allStockIds) {
        const group = lineGroups.get(stockItemId) ?? [];
        const editable = group.filter((line) => !isHistorical(line));
        const requested = requestedByStockItem.get(stockItemId);
        const historyQuantity = historyQuantityByStock.get(stockItemId) ?? 0;
        const editableQuantity = requested ? requested.quantity - historyQuantity : 0;
        if (editableQuantity <= 0) {
          for (const line of editable) await tx.orderLine.delete({ where: { id: line.id } });
          continue;
        }
        const item = requestedItemById.get(stockItemId)!;
        const rowIndex = pricingIndexByStockItem.get(stockItemId)!;
        const priced = reconciledTotals.lines[rowIndex]!;
        const row = pricingRows[rowIndex]!;
        const discountValue = row.discountValue ? dec(row.discountValue) : null;
        const data = {
          position: position++, quantity: editableQuantity, unitPrice: dec(row.unitPrice), lineDiscount: priced.lineDiscount,
          lineTotal: priced.lineTotal, discountType: row.discountType,
          discountValue,
          productTitle: item.product.title, variantLabel: item.variantLabel, sku: item.sku, imageUrl: item.imageUrl,
          productType: item.product.productType, listPrice: item.listPrice,
          attributesSnapshot: item.variant ? item.variant.attributes.map((attribute) => attribute.attributeValue.value) : [],
          productCostSnapshot: item.variant?.purchaseCost ?? item.product.purchaseCost ?? null, costSnapshotAt: new Date(),
          isPriceOverridden: !dec(row.unitPrice).equals(dec(item.discountPrice ?? item.sellingPrice)),
          status: holdsReservation ? lineMirrorStatus(order.internalStatus) : 'DISPATCHED' as OrderLineStatus,
        };
        if (editable.length > 0) {
          await tx.orderLine.update({ where: { id: editable[0]!.id }, data });
          for (const duplicate of editable.slice(1)) await tx.orderLine.delete({ where: { id: duplicate.id } });
        } else {
          await tx.orderLine.create({ data: { ...data, orderId: order.id, stockItemId, isPriceOverridden: !dec(row.unitPrice).equals(dec(item.discountPrice ?? item.sellingPrice)), productCostSnapshot: item.variant?.purchaseCost ?? item.product.purchaseCost ?? null } });
        }
      }

      if (order.customerId) await syncCustomerAddress(tx, order.customerId, input);
      const claimed = await tx.order.updateMany({ where: { id: order.id, version: input.expectedVersion }, data: { version: { increment: 1 } } });
      if (claimed.count !== 1) throw new VersionConflictError('order');
      await tx.order.update({
        where: { id: order.id },
        data: {
          customerName: input.customerName,
          customerPhone: normalizePhone(input.customerPhone) ?? input.customerPhone,
          customerAltPhone: input.customerAltPhone,
          deliveryAddress: input.deliveryAddress,
          deliveryDistrict: input.deliveryDistrict,
          deliveryUpazila: input.deliveryUpazila,
          deliveryNote: input.deliveryNote,
          internalNote: input.internalNote,
          courierNote: input.courierNote ?? null,
          grossAmount: reconciledTotals.grossAmount,
          lineDiscountTotal: reconciledTotals.lineDiscountTotal,
          orderDiscountType: input.orderDiscountType ?? null,
          orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
          orderDiscountAmount: reconciledTotals.orderDiscountAmount,
          deliveryCharge: reconciledTotals.deliveryCharge,
          customerCollectable: reconciledTotals.customerCollectable,
          isPriceOverridden: input.lines.some((line) => line.discountType === 'FIXED' && dec(line.discountValue ?? 0).greaterThan(0)),
          hasIncompleteCost: pricingRows.some((row) => row.historicalLine ? !row.historicalLine.productCostSnapshot : !row.item?.variant?.purchaseCost && !row.item?.product.purchaseCost),
        },
      });
      if (lineItemsChanged) {
        await tx.orderDeliveryLog.create({ data: { orderId: order.id, event: 'ADMIN_LINE_ITEMS_EDITED', detail: input.reason!.trim(), actorId: user.id, actorName: user.name } });
        await rederiveOrderStatus(tx, order.id, { user, reason: 'Reconciled internal order status after administrator line-item edit' });
      }
      await recordActivity(tx, user, {
        module: 'orders', action: lineItemsChanged ? 'ORDER_LINE_ITEMS_EDITED_AFTER_COURIER' : 'ORDER_EDITED_AFTER_DISPATCH',
        entityType: 'Order', entityId: order.id, entityRef: order.code, storeId: order.storeId,
        reason: input.reason ?? null,
        beforeData: { status: order.internalStatus, lineItems: order.lines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity, status: line.status })) },
        afterData: { lineItems: input.lines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })), customerCollectable: reconciledTotals.customerCollectable.toString() },
      });
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: `order.update.${input.orderId}` }, data: { resultRef: order.id } });
      return;
    }

    // Reconcile stock: release lines that disappeared / shrank, reserve growth.
    const holdsReservation = order.stockReservationHeld ?? statusHoldsReservation(order.internalStatus);
    const reservationChanges: Array<{ stockItemId: string; quantity: number }> = [];
    if (holdsReservation) {
      for (const line of order.lines) {
        const next = input.lines.find((candidate) => candidate.stockItemId === line.stockItemId);
        const delta = (next?.quantity ?? 0) - line.quantity;
        if (delta !== 0) reservationChanges.push({ stockItemId: line.stockItemId, quantity: delta });
      }
    }
    if (reservationChanges.length > 0) {
      const increases = reservationChanges.filter((change) => change.quantity > 0);
      const decreases = reservationChanges.filter((change) => change.quantity < 0);
      if (increases.length > 0) {
        await applyStockMovements(
          tx,
          reservationMovements(increases, order.storeId, 1, order),
          { actorId: user.id, actorName: user.name, referenceLabel: order.code },
        );
      }
      if (decreases.length > 0) {
        await applyStockMovements(
          tx,
          reservationMovements(decreases.map((change) => ({ ...change, quantity: Math.abs(change.quantity) })), order.storeId, -1, order),
          { actorId: user.id, actorName: user.name, referenceLabel: order.code },
        );
      }
    }

    // Rewrite lines: update existing (same stock item), insert new, delete removed.
    const keepLineIds: string[] = [];
    for (const [index, lineInput] of input.lines.entries()) {
      const existing = existingByStockItem.get(lineInput.stockItemId);
      const item = items.find((candidate) => candidate.id === lineInput.stockItemId)!;
      const referencePrice = item.discountPrice ?? item.sellingPrice;
      const overridden = !dec(lineInput.unitPrice).equals(referencePrice);
      const priced = totals.lines[index];
      if (existing) {
        // Lines that already progressed (delivered/exchanged) must not be rewritten.
        if (existing.status !== 'PENDING' && existing.status !== 'CONFIRMED' && existing.status !== 'READY_TO_DISPATCH' && existing.status !== 'ON_HOLD' && existing.status !== 'PRE_ORDER') {
          if (existing.quantity !== lineInput.quantity) {
            throw new DomainError('This line has already progressed and its quantity cannot be changed.', 'LINE_LOCKED');
          }
          keepLineIds.push(existing.id);
          continue;
        }
        await tx.orderLine.update({
          where: { id: existing.id },
          data: {
            position: index,
            quantity: lineInput.quantity,
            unitPrice: dec(lineInput.unitPrice),
            isPriceOverridden: overridden,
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
            productCostSnapshot: item.variant?.purchaseCost ?? item.product.purchaseCost ?? null,
            costSnapshotAt: new Date(),
          },
        });
        keepLineIds.push(existing.id);
      } else {
        const created = await tx.orderLine.create({
          data: {
            orderId: order.id,
            stockItemId: item.id,
            position: index,
            productTitle: item.product.title,
            variantLabel: item.variantLabel,
            sku: item.sku,
            imageUrl: item.imageUrl,
            productType: item.product.productType,
            listPrice: item.listPrice,
            attributesSnapshot: item.variant ? item.variant.attributes.map((attribute) => attribute.attributeValue.value) : [],
            quantity: lineInput.quantity,
            unitPrice: dec(lineInput.unitPrice),
            isPriceOverridden: overridden,
            discountType: lineInput.discountType ?? null,
            discountValue: lineInput.discountValue ? dec(lineInput.discountValue) : null,
            lineDiscount: priced.lineDiscount,
            lineTotal: priced.lineTotal,
            status: (lineMirrorStatus(order.internalStatus)),
            productCostSnapshot: item.variant?.purchaseCost ?? item.product.purchaseCost ?? null,
            costSnapshotAt: new Date(),
          },
          select: { id: true },
        });
        keepLineIds.push(created.id);
      }
    }
    const removedLines = order.lines.filter((line) => !keepLineIds.includes(line.id));
    for (const line of removedLines) {
      const hasHistory = line.status !== 'PENDING' && line.status !== 'CONFIRMED' && line.status !== 'READY_TO_DISPATCH' && line.status !== 'ON_HOLD' && line.status !== 'PRE_ORDER';
      if (hasHistory) throw new DomainError('An order line with dispatch/return history cannot be removed.', 'LINE_LOCKED');
      await tx.orderLine.delete({ where: { id: line.id } });
    }

    // Editing the delivery address is also a correction to the customer's
    // record; keep the profile in step so the next order refills from it.
    if (order.customerId) await syncCustomerAddress(tx, order.customerId, input);

    await tx.order.update({
      where: { id: order.id },
      data: {
        customerName: input.customerName,
        customerPhone: normalizePhone(input.customerPhone) ?? input.customerPhone,
        customerAltPhone: input.customerAltPhone,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        internalNote: input.internalNote,
        courierNote: ('channel' in input && input.channel === 'IN_STORE' ? null : input.courierNote) ?? null,
        grossAmount: totals.grossAmount,
        lineDiscountTotal: totals.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: totals.orderDiscountAmount,
        deliveryCharge: totals.deliveryCharge,
        customerCollectable: totals.customerCollectable,
        isPriceOverridden: input.lines.some((line) => line.discountType === 'FIXED' && dec(line.discountValue ?? 0).greaterThan(0)),
        version: { increment: 1 },
        hasIncompleteCost: input.lines.some((line) => {
          const item = items.find((candidate) => candidate.id === line.stockItemId);
          return !(item?.variant?.purchaseCost ?? item?.product.purchaseCost);
        }),
      },
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: dispatchLocked ? 'ORDER_EDITED_AFTER_DISPATCH' : 'ORDER_UPDATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      reason: input.reason ?? null,
      beforeData: { collectable: order.lines.length, status: order.internalStatus },
      afterData: { collectable: totals.customerCollectable.toString(), lines: input.lines.length },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
  });
}

/**
 * Changes the internal status. Uses the transition matrix; an override needs
 * the admin permission and a reason. Dispatch moves stock (consume reservation,
 * record SALE), cancel releases reservations. Courier and settlement fields are
 * never touched here.
 */
/**
 * Stock requirements for confirming an order (spec 7.6).
 *
 * Confirming is a promise to the customer that the goods exist, so it is
 * checked *before* the transition rather than discovered at dispatch. The
 * order's own reservation is already counted inside `reserved`, so the
 * shrinkable shortfall is `required - (onHand - (reserved - required))`.
 */
type StockShortageLine = {
  id: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  quantity: number;
};

type StockShortage = {
  lineId: string;
  sku: string;
  productTitle: string;
  required: number;
  available: number;
  shortBy: number;
};

function shortagesFromAvailability(
  lines: StockShortageLine[],
  availability: Map<string, { available: number }>,
  includesOwnReservation: boolean,
): StockShortage[] {
  const shortages: StockShortage[] = [];
  for (const line of lines) {
    const balance = availability.get(line.stockItemId);
    // Availability includes any reservations held by other orders. This order's
    // own quantity is added back only when it currently holds a reservation;
    // pre-orders never do.
    const reachable = (balance?.available ?? 0) + (includesOwnReservation ? line.quantity : 0);
    if (reachable < line.quantity) {
      const available = Math.max(0, reachable);
      shortages.push({
        lineId: line.id,
        sku: line.sku,
        productTitle: line.productTitle,
        required: line.quantity,
        available,
        shortBy: line.quantity - available,
      });
    }
  }
  return shortages;
}

function describeShortages(shortages: StockShortage[]): string {
  return shortages
    .map((line) => `${line.productTitle} (${line.sku}): required ${line.required}, available ${line.available}, short by ${line.shortBy}`)
    .join('; ');
}

async function lockedStockShortages(
  tx: Tx,
  storeId: string,
  lines: StockShortageLine[],
  includesOwnReservation: boolean,
): Promise<StockShortage[]> {
  if (lines.length === 0) return [];
  const locked = await lockStockBalances(
    tx,
    lines.map((line) => ({ stockItemId: line.stockItemId, storeId })),
  );
  const availability = new Map<string, { available: number }>();
  for (const balance of locked.values()) {
    availability.set(balance.stockItemId, { available: availableOf(balance) });
  }
  return shortagesFromAvailability(lines, availability, includesOwnReservation);
}

export async function stockShortagesFor(orderId: string, user?: SessionUser): Promise<StockShortage[]> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      storeId: true,
      internalStatus: true,
      stockReservationHeld: true,
      lines: {
        where: { status: { in: STOCK_ACTIVE_LINE_STATUSES } },
        select: { id: true, stockItemId: true, sku: true, productTitle: true, quantity: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (user && !canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  const availability = await getAvailability(order.storeId, order.lines.map((line) => line.stockItemId));
  return shortagesFromAvailability(order.lines, availability, order.stockReservationHeld ?? statusHoldsReservation(order.internalStatus));
}

export async function changeInternalStatus(
  user: SessionUser,
  input: { orderId: string; status: OrderInternalStatus; reason?: string | null; override?: boolean; allowStockOverride?: boolean },
): Promise<{ status: OrderInternalStatus }> {
  // The internal cancellation is committed first. Courier cancellation is a
  // separate best-effort provider operation, performed after the transaction so
  // it cannot trigger on a rejected status change or hold database locks.
  const result = await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        isExchange: true,
        version: true,
        internalStatus: true,
        stockReservationHeld: true,
        lines: { select: { id: true, stockItemId: true, sku: true, productTitle: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, damagedQuantity: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (input.status === 'CANCELLED' && order.isExchange) {
      throw new DomainError('Use the exchange cancellation workflow so the linked original units and replacement stock are reconciled.', 'EXCHANGE_CANCELLATION_REQUIRED');
    }
    const from = order.internalStatus;
    if (from === input.status) return { status: from, cancelCourier: false };
    if (input.status === 'CANCELLED' && !order.isExchange) {
      const activeExchangeLinks = await tx.exchangeLink.count({ where: { originalOrderId: order.id, status: { not: 'CANCELLED' } } });
      if (activeExchangeLinks > 0) {
        throw new DomainError('Resolve or cancel the linked replacement orders before cancelling this original order.', 'EXCHANGE_RELATIONSHIP_ACTIVE');
      }
    }

    if (input.status === 'PARTIALLY_DELIVERED' || input.status === 'DELIVERED') {
      throw new DomainError('Delivery quantities can only be changed in Return & Delivery.', 'DELIVERY_QUANTITY_REQUIRED');
    }
    if (input.status === 'READY_TO_DISPATCH') {
      if (!input.override) {
        throw new DomainError('Ready to Dispatch is reached by successful courier booking. Use the courier booking workflow.', 'COURIER_BOOKING_REQUIRED');
      }
      if (!user.isAdministrator && !hasOrderStatusOverride(user.permissions)) {
        throw new ForbiddenError('You do not have permission to override order status.');
      }
      const activeLines = order.lines.filter((line) => line.status !== 'CANCELLED');
      if (from !== 'CONFIRMED' || activeLines.length === 0 || activeLines.some((line) => line.status !== 'CONFIRMED')) {
        throw new DomainError('A manual Ready to Dispatch override is allowed only for a homogeneous Confirmed order.', 'MIXED_QUANTITY_STATUS');
      }
    }
    if (from === 'DELIVERED' && input.status === 'EXCHANGE_PROCESSING') {
      throw new DomainError('Start an exchange from the Exchange section so the selected quantities are linked.', 'EXCHANGE_WORKFLOW_REQUIRED');
    }
    if (['PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED'].includes(input.status)) {
      throw new DomainError('Use the delivery, return, or exchange workflow to derive this status from its linked quantities.', 'WORKFLOW_ACTION_REQUIRED');
    }

    if (input.override) {
      if (!user.isAdministrator && !hasOrderStatusOverride(user.permissions)) {
        throw new ForbiddenError('You do not have permission to override order status.');
      }
      const reason = input.reason?.trim() ?? '';
      if (from === 'PRE_ORDER' && !['PRE_ORDER', 'CANCELLED'].includes(input.status)) {
        const preOrderLines = order.lines
          .filter((line) => STOCK_ACTIVE_LINE_STATUSES.includes(line.status))
          .map((line) => ({ id: line.id, stockItemId: line.stockItemId, sku: line.sku, productTitle: line.productTitle, quantity: line.quantity }));
        const shortages = await lockedStockShortages(tx, order.storeId, preOrderLines, false);
        if (shortages.length > 0) {
          const details = describeShortages(shortages);
          throw new ValidationError(`This pre-order cannot be advanced until every line has sufficient available stock. ${details}`, { stock: [details] });
        }
      }
      // An override never books a courier or moves stock. The only line mirror
      // is the explicitly validated administrative Ready override; all other
      // overrides change only the order header and its audit record.
      await tx.order.update({
        where: { id: order.id },
        data: {
          internalStatus: input.status,
          // Backfill a legacy null from its pre-override state so subsequent
          // availability math preserves the real reservation balance.
          stockReservationHeld: order.stockReservationHeld ?? statusHoldsReservation(from),
          version: { increment: 1 },
        },
      });
      if (input.status === 'READY_TO_DISPATCH') {
        const readyLines = order.lines.filter((line) => ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(line.status));
        await tx.orderLine.updateMany({ where: { orderId: order.id, status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'] } }, data: { status: 'READY_TO_DISPATCH' } });
        for (const line of readyLines) {
          if (line.status !== 'READY_TO_DISPATCH') {
            await writeStatusHistory(tx, {
              orderId: order.id,
              from: line.status,
              to: 'READY_TO_DISPATCH',
              scope: 'LINE',
              orderLineId: line.id,
              quantity: line.quantity,
              reason,
              user,
            });
          }
        }
      }
      await writeStatusHistory(tx, { orderId: order.id, from, to: input.status, scope: 'ORDER', reason, user });
      await recordActivity(tx, user, {
        module: 'orders',
        action: input.status === 'READY_TO_DISPATCH' ? 'ORDER_READY_STATUS_OVERRIDE' : 'ORDER_STATUS_OVERRIDE',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason,
        beforeData: { status: from },
        afterData: { status: input.status, override: true, courierBookingPerformed: false },
      });
      return { status: input.status, cancelCourier: false };
    }

    // A pre-order may not leave that state for a fulfillment or holding status
    // until every active line is covered. Normal Pending -> Confirmed keeps its
    // separate stock-override permission.
    const advancingPreOrder = from === 'PRE_ORDER' && !['PRE_ORDER', 'CANCELLED'].includes(input.status);
    const confirming = input.status === 'CONFIRMED' && from !== 'CONFIRMED';
    if (advancingPreOrder || confirming) {
      const stockLines = order.lines
        .filter((line) => STOCK_ACTIVE_LINE_STATUSES.includes(line.status))
        .map((line) => ({
          id: line.id,
          stockItemId: line.stockItemId,
          sku: line.sku,
          productTitle: line.productTitle,
          quantity: line.quantity,
        }));
      const shortages = await lockedStockShortages(tx, order.storeId, stockLines, order.stockReservationHeld ?? statusHoldsReservation(from));
      if (advancingPreOrder && shortages.length > 0) {
        const target = input.status.replaceAll('_', ' ').toLowerCase();
        const details = describeShortages(shortages);
        throw new ValidationError(`This pre-order cannot move to ${target} until every active line has enough available stock. ${details}`, {
          stock: [details],
        });
      }
      if (confirming && shortages.length > 0 && !input.allowStockOverride) {
        const details = describeShortages(shortages);
        throw new ValidationError(`Stock is too short to confirm this order. ${details}`, { stock: [details] });
      }
    }
    const allowed = canTransitionInternal(from, input.status);
    if (!allowed) {
      if (!input.override) {
        throw new DomainError(
          `Cannot move an order from ${from.replaceAll('_', ' ').toLowerCase()} to ${input.status.replaceAll('_', ' ').toLowerCase()} without an administrator override.`,
          'INVALID_TRANSITION',
        );
      }
      if (!input.reason || input.reason.trim().length < 5) {
        throw new ValidationError('An override requires a reason.', { reason: ['Provide a reason of at least 5 characters'] });
      }
    }

    const wasHolding = order.stockReservationHeld ?? statusHoldsReservation(from);
    const willHold = statusHoldsReservation(input.status);
    const activeLines = order.lines.filter((line) => line.status !== 'CANCELLED');

    // Dispatch consumes any held reservation and records the sale. A whole-order
    // move is only safe while every applicable quantity has the same source
    // status; mixed outcomes stay in the quantity workflow.
    if (input.status === 'DISPATCHED') {
      const dispatchableStatuses = new Set<OrderLineStatus>(['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH']);
      const sourceStatuses = new Set(activeLines.map((line) => line.status));
      if (activeLines.length === 0 || sourceStatuses.size !== 1 || !dispatchableStatuses.has(activeLines[0]!.status)) {
        throw new DomainError('This order has mixed or non-dispatchable quantity statuses. Resolve it in the appropriate quantity workflow first.', 'MIXED_QUANTITY_STATUS');
      }
      await applyStockMovements(
        tx,
        activeLines.flatMap((line) => [
          ...(wasHolding
            ? [{
                stockItemId: line.stockItemId,
                storeId: order.storeId,
                bucket: 'SELLABLE' as const,
                quantity: -line.quantity,
                type: 'RESERVATION_RELEASE' as const,
                referenceType: 'Order',
                referenceId: order.id,
                referenceNumber: order.code,
                reason: 'Reservation consumed on dispatch',
              }]
            : []),
          {
            stockItemId: line.stockItemId,
            storeId: order.storeId,
            bucket: 'SELLABLE' as const,
            quantity: -line.quantity,
            type: 'SALE' as const,
            referenceType: 'Order',
            referenceId: order.id,
            referenceNumber: order.code,
            reason: 'Order dispatched',
            allowNegative: input.allowStockOverride ?? false,
          },
        ]),
        { actorId: user.id, actorName: user.name, referenceLabel: order.code },
      );
      await tx.orderLine.updateMany({
        where: { orderId: order.id, status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'] } },
        data: { status: 'DISPATCHED' },
      });
      for (const line of activeLines) {
        await writeStatusHistory(tx, {
          orderId: order.id,
          from: line.status,
          to: 'DISPATCHED',
          scope: 'LINE',
          orderLineId: line.id,
          quantity: line.quantity,
          reason: input.reason ?? 'Order dispatched',
          user,
        });
      }
    }

    // Any move that leaves the reservation-holding set releases the reservation.
    if (wasHolding && !willHold && input.status !== 'DISPATCHED') {
      await applyStockMovements(
        tx,
        reservationMovements(activeLines.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })), order.storeId, -1, order),
        { actorId: user.id, actorName: user.name, referenceLabel: order.code },
      );
    }
    if (input.status === 'CANCELLED') {
      await tx.orderLine.updateMany({ where: { orderId: order.id }, data: { status: 'CANCELLED' } });
    }

    // Re-entering a reservation-holding state from a cancelled order re-reserves.
    if (!wasHolding && willHold) {
      /*
       * Cancelling marks every line CANCELLED. Bringing the order back has to
       * undo that first, otherwise the order reads as pending while every one of
       * its lines is still cancelled — the line mirror below skips CANCELLED, so
       * it would silently stay that way and the picker/packing list would see
       * nothing to ship.
       *
       * Only lines that were cancelled are revived; a line that was already
       * returned or exchanged keeps that history.
       */
      await tx.orderLine.updateMany({
        where: { orderId: order.id, status: 'CANCELLED' },
        data: { status: 'PENDING' },
      });
      const resumable = order.lines.filter((line) => line.status !== 'DISPATCHED' && line.status !== 'DELIVERED');
      if (resumable.length > 0) {
        await applyStockMovements(
          tx,
          reservationMovements(resumable.map((line) => ({ stockItemId: line.stockItemId, quantity: line.quantity })), order.storeId, 1, order),
          { actorId: user.id, actorName: user.name, referenceLabel: order.code },
        );
      }
    }

    const timestamps: Prisma.OrderUpdateInput = {};
    if (input.status === 'CONFIRMED') timestamps.confirmedAt = new Date();
    if (input.status === 'DISPATCHED') timestamps.dispatchedAt = new Date();
    if (input.status === 'CANCELLED') timestamps.cancelledAt = new Date();

    await tx.order.update({
      where: { id: order.id },
      data: {
        internalStatus: input.status,
        stockReservationHeld: willHold,
        version: { increment: 1 },
        ...(input.status === 'CANCELLED' ? { cancelReason: input.reason ?? 'Cancelled' } : {}),
        ...timestamps,
      },
    });
    // Keep line-level statuses aligned for the pre-dispatch lifecycle.
    // Line statuses only mirror internal statuses that exist in BOTH enums.
    const lineMirror: OrderLineStatus[] = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING'];
    if (lineMirror.includes(input.status as OrderLineStatus)) {
      await tx.orderLine.updateMany({
        where: { orderId: order.id, status: { notIn: ['CANCELLED', 'DELIVERED', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'EXCHANGE_PROCESSING'] } },
        data: { status: input.status as OrderLineStatus },
      });
    }
    await writeStatusHistory(tx, { orderId: order.id, from, to: input.status, scope: 'ORDER', reason: input.reason ?? null, user });
    await recordActivity(tx, user, {
      module: 'orders',
      action: allowed ? 'ORDER_STATUS_CHANGED' : 'ORDER_STATUS_OVERRIDE',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason ?? null,
      beforeData: { status: from },
      afterData: { status: input.status },
    });
    return {
      status: input.status,
      cancelCourier: input.status === 'CANCELLED' && from === 'READY_TO_DISPATCH' && !input.override,
    };
  });
  await withTransaction(async (tx) => {
    await recalculateOrderProfitLoss(tx, input.orderId);
  });

  if (result.cancelCourier) {
    try {
      const { attemptCourierCancellationForOrderCancellation } = await import('@/features/courier/service');
      await attemptCourierCancellationForOrderCancellation(user, input.orderId, input.reason!.trim());
    } catch {
      // Courier cancellation is tracked separately; its failure never reopens
      // an internally cancelled order.
    }
  }
  return { status: result.status };
}

/**
 * Records the user-facing quantity transitions from Return & Delivery.
 *
 * Exchange-processing and exchanged are deliberately absent from the input
 * contract. Only createExchangeOrder may begin exchange processing, and only a
 * committed physical receipt of the linked originals may complete it.
 */
export async function recordLineStatusChanges(
  user: SessionUser,
  input: {
    orderId: string;
    expectedVersion: number;
    idempotencyKey: string;
    reason: string;
    reasonKind: 'CUSTOMER_REJECTED' | 'WRONG_SIZE' | 'DEFECTIVE' | 'WRONG_ITEM' | 'COURIER_RETURN' | 'OTHER';
    changes: Array<{ orderLineId: string; quantity: number; status: 'DELIVERED' | 'RETURN_PROCESSING' | 'RETURNED' | 'DAMAGED' }>;
  },
): Promise<{ orderId: string; units: number; changes: number; status: OrderInternalStatus | null; entryIds: string[]; returnCodes: string[] }> {
  if (input.changes.length === 0) throw new ValidationError('Record at least one quantity change.');
  if (input.changes.some((change) => change.status === 'RETURNED' || change.status === 'DAMAGED')) {
    throw new DomainError('Returned and Damaged are recorded only through the physical receiving workflow.', 'PHYSICAL_RECEIPT_REQUIRED');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `order.line-outcomes.${input.orderId}`);
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, code: true, storeId: true, internalStatus: true, version: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    if (order.version !== input.expectedVersion) throw new VersionConflictError('order');

    const lineIds = input.changes.map((change) => change.orderLineId);
    if (new Set(lineIds).size !== lineIds.length) throw new ValidationError('The same order line may only appear once.');
    const lines = await tx.orderLine.findMany({
      where: { id: { in: lineIds }, orderId: order.id },
      select: {
        id: true,
        stockItemId: true,
        quantity: true,
        status: true,
        returnedQuantity: true,
        restockedQuantity: true,
        damagedQuantity: true,
        exchangedQuantity: true,
        productTitle: true,
        sku: true,
        returnEntries: {
          select: {
            id: true,
            quantity: true,
            status: true,
            receivedQuantity: true,
            receivedAt: true,
            restockedQuantity: true,
            damagedQuantity: true,
            receipts: { select: { id: true } },
          },
        },
      },
    });
    if (lines.length !== input.changes.length) throw new ValidationError('A selected line does not belong to this order.');

    for (const change of input.changes) {
      const line = lines.find((candidate) => candidate.id === change.orderLineId)!;
      if (change.status === 'DELIVERED' && !['DISPATCHED', 'RETURN_PROCESSING'].includes(line.status)) {
        throw new DomainError(`${line.productTitle}: no dispatched quantity is available to record as delivered.`, 'LINE_NOT_DISPATCHED');
      }
      if (!canTransitionLine(line.status, change.status)) {
        throw new DomainError(`${line.productTitle}: ${line.status.replaceAll('_', ' ')} cannot move to ${change.status.replaceAll('_', ' ')}.`, 'INVALID_LINE_TRANSITION');
      }
      if (!Number.isInteger(change.quantity) || change.quantity <= 0 || change.quantity > line.quantity) {
        throw new DomainError(`${line.productTitle}: choose between 1 and ${line.quantity} units.`, 'OUTCOME_EXCEEDS_QUANTITY');
      }
      if (change.status === 'DELIVERED' && line.status === 'DISPATCHED' && !user.isAdministrator && !user.permissions.has('orders.dispatch')) {
        throw new ForbiddenError('You need orders.dispatch permission to record delivered quantities.');
      }
      if (change.status === 'RETURN_PROCESSING') {
        if (!['DISPATCHED', 'DELIVERED'].includes(line.status)) {
          throw new DomainError(`${line.productTitle}: only dispatched or delivered units may enter return processing.`, 'LINE_NOT_RETURNABLE');
        }
        const returnable = line.quantity - line.returnedQuantity - line.exchangedQuantity;
        if (change.quantity > returnable) {
          throw new DomainError(`${line.productTitle}: only ${Math.max(0, returnable)} unit(s) remain returnable.`, 'RETURN_EXCEEDS_QUANTITY');
        }
        if (!user.isAdministrator && !user.permissions.has('returns.manage')) {
          throw new ForbiddenError('You need returns.manage permission to start return processing.');
        }
      }
      if (line.status === 'RETURN_PROCESSING' && change.status === 'DELIVERED' && !user.isAdministrator && !user.permissions.has('returns.manage')) {
        throw new ForbiddenError('You need returns.manage permission to reverse a pending return.');
      }
      if (change.status === 'DELIVERED' && line.status === 'RETURN_PROCESSING') {
        const activeEntries = line.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
        if (
          change.quantity !== line.quantity ||
          activeEntries.length === 0 ||
          activeEntries.some((entry) => entry.receivedQuantity > 0 || entry.receivedAt || entry.receipts.length > 0) ||
          activeEntries.reduce((sum, entry) => sum + entry.quantity, 0) !== line.quantity
        ) {
          throw new DomainError('Only a fully unreceived expected return can be reversed to Delivered.', 'RETURN_ALREADY_RECEIVED');
        }
      }
      if ((line.status === 'RETURNED' && change.status === 'DAMAGED') || (line.status === 'DAMAGED' && change.status === 'RETURNED')) {
        if (change.quantity !== line.quantity) {
          throw new DomainError('A received return disposition can only be corrected for the entire split quantity.', 'PARTIAL_DISPOSITION_REVERSAL');
        }
        const sourceStockQuantity = line.status === 'RETURNED' ? line.restockedQuantity : line.damagedQuantity;
        if (sourceStockQuantity < change.quantity) {
          throw new DomainError('The recorded stock disposition does not cover this line quantity.', 'DISPOSITION_QUANTITY_MISMATCH');
        }
        if (!user.isAdministrator && !user.permissions.has('returns.manage')) {
          throw new ForbiddenError('You need returns.manage permission to correct a return disposition.');
        }
      }
    }

    const claimed = await tx.order.updateMany({
      where: { id: order.id, version: input.expectedVersion },
      data: { version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new VersionConflictError('order');

    const before: Array<{ lineId: string; sku: string; quantity: number; status: string }> = [];
    const after: Array<{ lineId: string; sku: string; quantity: number; status: string; returnCode?: string }> = [];
    const entryIds: string[] = [];
    const returnCodes: string[] = [];
    let units = 0;

    for (const change of input.changes) {
      const sourceLine = lines.find((candidate) => candidate.id === change.orderLineId)!;
      const fromStatus = sourceLine.status;
      let targetLineId = sourceLine.id;
      let returnCode: string | undefined;
      before.push({ lineId: sourceLine.id, sku: sourceLine.sku, quantity: change.quantity, status: fromStatus });

      if (fromStatus === 'RETURN_PROCESSING' && change.status === 'DELIVERED') {
        const activeEntries = sourceLine.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
        for (const entry of activeEntries) await tx.returnEntry.update({ where: { id: entry.id }, data: { status: 'CANCELLED' } });
        await tx.orderLine.update({ where: { id: sourceLine.id }, data: { status: 'DELIVERED', returnedQuantity: 0 } });
      } else {
        if (change.quantity < sourceLine.quantity) {
          const split = await splitOrderLine(tx, {
            lineId: sourceLine.id,
            quantity: change.quantity,
            status: change.status as OrderLineStatus,
            label: `${fromStatus.replaceAll('_', ' ')} to ${change.status.replaceAll('_', ' ')} · ${input.reason}`,
          });
          if (!split) throw new ConflictError('Could not split the requested quantity.');
          targetLineId = split.newLineId;
        } else {
          await tx.orderLine.update({ where: { id: sourceLine.id }, data: { status: change.status as OrderLineStatus } });
        }

        if (change.status === 'RETURN_PROCESSING') {
          const code = await nextDocumentNumber(tx, 'RETURN');
          const entry = await tx.returnEntry.create({
            data: {
              code,
              orderId: order.id,
              orderLineId: targetLineId,
              quantity: change.quantity,
              reasonKind: input.reasonKind,
              note: input.reason,
              status: 'RETURN_PROCESSING',
              actorId: user.id,
              actorName: user.name,
            },
            select: { id: true, code: true },
          });
          returnCode = entry.code;
          entryIds.push(entry.id);
          returnCodes.push(entry.code);
          await tx.orderLine.update({
            where: { id: targetLineId },
            data: { status: 'RETURN_PROCESSING', returnedQuantity: change.quantity },
          });
        }
      }

      await writeStatusHistory(tx, {
        orderId: order.id,
        from: fromStatus,
        to: change.status,
        scope: 'LINE',
        orderLineId: targetLineId,
        quantity: change.quantity,
        reason: input.reason,
        user,
      });
      after.push({ lineId: targetLineId, sku: sourceLine.sku, quantity: change.quantity, status: change.status, ...(returnCode ? { returnCode } : {}) });
      units += change.quantity;
    }

    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'LINE_STATUS_CHANGED',
        detail: after.map((change) => `${change.sku} ×${change.quantity} · ${change.status.replaceAll('_', ' ')}`).join(' | '),
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'LINE_STATUS_CHANGED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason,
      beforeData: { lines: before },
      afterData: { lines: after },
    });
    const status = await rederiveOrderStatus(tx, order.id, { user, reason: input.reason });
    await recalculateOrderProfitLoss(tx, order.id);
    await tx.idempotencyKey.updateMany({
      where: { key: input.idempotencyKey, scope: `order.line-outcomes.${input.orderId}` },
      data: { resultRef: order.id },
    });
    return { orderId: order.id, units, changes: input.changes.length, status, entryIds, returnCodes };
  });
}

type LinkedReceiptRequirements = { returnUnits: number; exchangeUnits: number };

async function linkedReceiptRequirements(tx: Tx, orderId: string): Promise<LinkedReceiptRequirements> {
  const returns = await tx.returnEntry.findMany({
    where: { orderId, status: { not: 'CANCELLED' } },
    select: { quantity: true, receivedQuantity: true, receivedAt: true, status: true, restockedQuantity: true, damagedQuantity: true },
  });
  const returnUnits = returns.reduce((total, entry) => {
    const legacyReceived = Boolean(
      entry.receivedAt && entry.receivedQuantity === 0 && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED', 'INSPECTED', 'DAMAGED'].includes(entry.status),
    );
    const received = entry.receivedQuantity > 0
      ? Math.min(entry.quantity, entry.receivedQuantity)
      : legacyReceived
        ? entry.quantity
        : 0;
    const outstanding = Math.max(0, entry.quantity - received);
    const dispositioned = Math.min(entry.quantity, entry.restockedQuantity + entry.damagedQuantity);
    const dispositionOutstanding = legacyReceived && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'].includes(entry.status)
      ? Math.max(0, entry.quantity - dispositioned)
      : legacyReceived
        ? 0
        : Math.max(0, received - dispositioned);
    return total + outstanding + dispositionOutstanding;
  }, 0);

  const links = await tx.exchangeLink.findMany({
    where: { status: { not: 'CANCELLED' }, OR: [{ originalOrderId: orderId }, { exchangeOrderId: orderId }] },
    select: { quantity: true, goodsReceivedQuantity: true, goodsReceivedAt: true },
  });
  const exchangeUnits = links.reduce((total, link) => {
    const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0 ? link.quantity : link.goodsReceivedQuantity;
    return total + Math.max(0, link.quantity - received);
  }, 0);
  return { returnUnits, exchangeUnits };
}

/** Resolves the independent courier-delivery attention flag with an audited reason. */
export async function resolveDeliveryAttention(user: SessionUser, orderId: string, reason: string): Promise<void> {
  if (reason.trim().length < 5) throw new ValidationError('A resolution reason of at least 5 characters is required.', { reason: ['Required'] });
  if (!user.isAdministrator && !(['orders.dispatch', 'returns.manage', 'returns.inspect'] as const).some((permission) => user.permissions.has(permission))) {
    throw new ForbiddenError('You need delivery or return permissions to resolve this attention flag.');
  }
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, storeId: true, attentionNeeded: true, courierStatus: true, version: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    if (!order.attentionNeeded) return;

    const unresolvedOutcomeLines = await tx.orderLine.count({
      where: {
        orderId: order.id,
        status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED'] },
      },
    });
    if (unresolvedOutcomeLines > 0 && ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'].includes(order.courierStatus)) {
      throw new DomainError(
        `Dispatch the parcel and record outcomes for all unresolved quantities in the Delivery workflow before resolving this attention flag (${unresolvedOutcomeLines} line(s) still unresolved).`,
        'DELIVERY_OUTCOMES_OUTSTANDING',
      );
    }
    const outstanding = await linkedReceiptRequirements(tx, order.id);
    if (outstanding.returnUnits > 0 || outstanding.exchangeUnits > 0) {
      throw new DomainError(
        `Resolve linked receipts before clearing this flag (${outstanding.returnUnits} return unit(s), ${outstanding.exchangeUnits} exchange unit(s) outstanding).`,
        'LINKED_RECEIPTS_OUTSTANDING',
      );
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
 * Line splitting shared by the return and exchange flows (spec 9.2 / 10.1).
 *
 * A line holds exactly one status, so a partial quantity cannot stay on the same
 * row as what remains Delivered. The kept units stay where they are and the moved
 * units get their own line, with the line total and discount share divided
 * proportionally. The cost snapshot is per unit, so it is copied unchanged.
 *
 * Returns null when the move covers the whole line — nothing needs splitting then.
 */
export async function splitOrderLine(
  tx: Tx,
  input: {
    lineId: string;
    quantity: number;
    status: OrderLineStatus;
    /** Defaults to "Split from line N". */
    label?: string;
  },
): Promise<{ newLineId: string; keptLineId: string } | null> {
  const line = await tx.orderLine.findUniqueOrThrow({
    where: { id: input.lineId },
    select: {
      id: true,
      orderId: true,
      position: true,
      quantity: true,
      returnedQuantity: true,
      restockedQuantity: true,
      damagedQuantity: true,
      exchangedQuantity: true,
      pendingInspectionQuantity: true,
      inspectionStatus: true,
      inspectedOutcomeAt: true,
      unitPrice: true,
      listPrice: true,
      lineTotal: true,
      lineDiscount: true,
      discountType: true,
      discountValue: true,
      productCostSnapshot: true,
      costSnapshotAt: true,
      stockItemId: true,
      productTitle: true,
      variantLabel: true,
      sku: true,
      imageUrl: true,
      productType: true,
      attributesSnapshot: true,
      isPriceOverridden: true,
      order: { select: { code: true } },
    },
  });
  const moved = input.quantity;
  if (moved <= 0 || moved >= line.quantity) return null;
  const kept = line.quantity - moved;

  // Proportional division: keep the original line's money for the kept units and
  // give the moved units their exact share. The last unit absorbs any rounding so
  // the two halves always add back up to the original.
  const unitLineTotal = dec(line.lineTotal).div(line.quantity);
  const movedLineTotal = money(unitLineTotal.times(moved));
  const keptLineTotal = money(dec(line.lineTotal).minus(movedLineTotal));
  const unitDiscount = dec(line.lineDiscount).div(line.quantity);
  const movedDiscount = money(unitDiscount.times(moved));
  const keptDiscount = money(dec(line.lineDiscount).minus(movedDiscount));
  const movedDiscountValue = line.discountValue
    ? line.discountType === 'PERCENT'
      ? line.discountValue
      : money(dec(line.discountValue).times(moved).div(line.quantity))
    : null;
  const keptDiscountValue = line.discountValue
    ? line.discountType === 'PERCENT'
      ? line.discountValue
      : money(dec(line.discountValue).minus(movedDiscountValue ?? 0))
    : null;
  const movedCounter = (value: number) => Math.min(moved, Math.max(0, Math.round((value * moved) / line.quantity)));
  const movedReturned = movedCounter(line.returnedQuantity);
  const movedRestocked = movedCounter(line.restockedQuantity);
  const movedDamaged = movedCounter(line.damagedQuantity);
  const movedExchanged = movedCounter(line.exchangedQuantity);
  const movedPendingInspection = movedCounter(line.pendingInspectionQuantity);
  await tx.orderLine.update({
    where: { id: line.id },
    data: {
      quantity: kept,
      returnedQuantity: line.returnedQuantity - movedReturned,
      restockedQuantity: line.restockedQuantity - movedRestocked,
      damagedQuantity: line.damagedQuantity - movedDamaged,
      exchangedQuantity: line.exchangedQuantity - movedExchanged,
      pendingInspectionQuantity: line.pendingInspectionQuantity - movedPendingInspection,
      lineTotal: keptLineTotal,
      lineDiscount: keptDiscount,
      discountValue: keptDiscountValue,
      productCostSnapshot: line.productCostSnapshot,
    },
  });

  const inheritedHistory = await tx.orderStatusHistory.findMany({
    where: { orderId: line.orderId, orderLineId: line.id, scope: 'LINE' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      fromStatus: true,
      toStatus: true,
      quantity: true,
      reason: true,
      note: true,
      actorId: true,
      actorName: true,
      isSystem: true,
      createdAt: true,
    },
  });

  const created = await tx.orderLine.create({
    data: {
      orderId: line.orderId,
      stockItemId: line.stockItemId,
      position: (await tx.orderLine.count({ where: { orderId: line.orderId } })) + 1,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      imageUrl: line.imageUrl,
      productType: line.productType,
      listPrice: line.listPrice,
      attributesSnapshot: line.attributesSnapshot as Prisma.InputJsonValue,
      quantity: moved,
      unitPrice: line.unitPrice,
      isPriceOverridden: line.isPriceOverridden,
      discountType: line.discountType,
      discountValue: movedDiscountValue,
      lineDiscount: movedDiscount,
      lineTotal: movedLineTotal,
      status: input.status,
      inspectionStatus: line.inspectionStatus,
      returnedQuantity: movedReturned,
      restockedQuantity: movedRestocked,
      damagedQuantity: movedDamaged,
      exchangedQuantity: movedExchanged,
      pendingInspectionQuantity: movedPendingInspection,
      inspectedOutcomeAt: line.inspectedOutcomeAt,
      productCostSnapshot: line.productCostSnapshot,
      costSnapshotAt: line.costSnapshotAt,
      sourceOrderLineId: line.id,
      splitFromPosition: line.position + 1,
      metadata: { splitFrom: input.label ?? `Split from line ${line.position + 1}` },
    },
    select: { id: true },
  });

  if (inheritedHistory.length > 0) {
    await tx.orderStatusHistory.createMany({
      data: inheritedHistory.map((event) => ({
        orderId: line.orderId,
        orderLineId: created.id,
        scope: 'LINE',
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        quantity: input.quantity,
        reason: event.reason,
        note: event.note,
        actorId: event.actorId,
        actorName: event.actorName,
        isSystem: event.isSystem,
        createdAt: event.createdAt,
      })),
    });
  }

  await prismaActivity(tx, {
    orderId: line.orderId,
    orderCode: line.order.code,
    lineId: created.id,
    quantity: moved,
    kept,
  });

  return { newLineId: created.id, keptLineId: line.id };
}

async function prismaActivity(
  tx: Tx,
  input: { orderId: string; orderCode: string; lineId: string; quantity: number; kept: number },
): Promise<void> {
  await tx.orderDeliveryLog.create({
    data: {
      orderId: input.orderId,
      event: 'LINE_SPLIT',
      detail: `${input.orderCode}: ${input.quantity} unit(s) split from a line of ${input.quantity + input.kept}, ${input.kept} kept`,
      isSystem: true,
    },
  });
}

/**
 * Re-derives the order header from quantity-level line outcomes in the caller's
 * transaction. Before dispatch the header leads; after dispatch the lines are
 * the source of truth. Header history and activity are written atomically with
 * outcome changes; courier attention remains an independent flag.
 */
export async function rederiveOrderStatus(
  tx: Tx,
  orderId: string,
  options: { user?: SessionUser | null; reason: string },
): Promise<OrderInternalStatus | null> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { id: true, code: true, storeId: true, internalStatus: true, version: true, deliveredAt: true },
  });
  if (!DERIVABLE_ORDER_STATUSES.includes(order.internalStatus)) return null;

  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { status: true } });
  const lineStatuses = lines.map((line) => line.status);
  const derived = deriveOrderStatusFromLines(lineStatuses);
  if (derived === null) return null;

  const statusChanged = derived !== order.internalStatus;
  const addDeliveryTimestamp = derived === 'DELIVERED' && order.deliveredAt === null;

  // This function is called only alongside a committed line/outcome mutation;
  // bump the aggregate version even when its displayed status remains the same.
  const changed = await tx.order.updateMany({
    where: { id: order.id, version: order.version },
    data: {
      ...(statusChanged ? { internalStatus: derived } : {}),
      ...(addDeliveryTimestamp ? { deliveredAt: new Date() } : {}),
      version: { increment: 1 },
    },
  });
  if (changed.count !== 1) throw new VersionConflictError('order');

  if (statusChanged) {
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.internalStatus,
        toStatus: derived,
        scope: 'ORDER',
        reason: options.reason,
        actorId: options.user?.id ?? null,
        actorName: options.user?.name ?? 'System',
        isSystem: true,
      },
    });
    await recordActivity(tx, options.user ?? null, {
      module: 'orders',
      action: 'ORDER_STATUS_DERIVED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: options.reason,
      beforeData: { status: order.internalStatus },
      afterData: { status: derived },
    });
  }
  await recalculateOrderProfitLoss(tx, orderId);
  return statusChanged ? derived : null;
}

export async function getOrderDetail(id: string) {
  const order = await prisma.order.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      channel: true,
      orderDate: true,
      createdAt: true,
      // Milestone timestamps: the detail page states the order's timeline.
      confirmedAt: true,
      dispatchedAt: true,
      deliveredAt: true,
      cancelledAt: true,
      internalStatus: true,
      courierStatus: true,
      settlementStatus: true,
      storeId: true,
      customerId: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      deliveryNote: true,
      internalNote: true,
      courierNote: true,
      grossAmount: true,
      lineDiscountTotal: true,
      orderDiscountType: true,
      orderDiscountValue: true,
      orderDiscountAmount: true,
      deliveryCharge: true,
      customerCollectable: true,
      amountPaid: true,
      collectedAmount: true,
      refundedAmount: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      courierDeductionOther: true,
      courierDeductionReturn: true,
      profitLossAmount: true,
      profitLossResolved: true,
      resolvedLineItemCost: true,
      isPriceOverridden: true,
      attentionNeeded: true,
      attentionNeededAt: true,
      attentionNeededResolvedAt: true,
      attentionNeededResolvedById: true,
      attentionNeededResolution: true,
      courierSyncStatus: true,
      version: true,
      isExchange: true,
      originalOrderId: true,
      cancelReason: true,
      store: { select: { id: true, name: true } },
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          stockItemId: true,
          productTitle: true,
          variantLabel: true,
          sku: true,
          imageUrl: true,
          productType: true,
          listPrice: true,
          quantity: true,
          unitPrice: true,
          productCostSnapshot: true,
          isPriceOverridden: true,
          discountType: true,
          discountValue: true,
          lineDiscount: true,
          lineTotal: true,
          status: true,
          inspectionStatus: true,
          returnedQuantity: true,
          restockedQuantity: true,
          damagedQuantity: true,
          exchangedQuantity: true,
          pendingInspectionQuantity: true,
          sourceOrderLineId: true,
          splitFromPosition: true,
          createdAt: true,
          attributesSnapshot: true,
        },
      },
      statusHistory: { orderBy: { createdAt: 'desc' }, select: { id: true, fromStatus: true, toStatus: true, scope: true, orderLineId: true, quantity: true, reason: true, note: true, actorName: true, createdAt: true, isSystem: true } },
      deliveries: { orderBy: { createdAt: 'desc' }, select: { id: true, event: true, detail: true, actorName: true, createdAt: true, isSystem: true } },
      consignment: {
        select: {
          id: true,
          provider: true,
          consignmentId: true,
          trackingCode: true,
          trackingUrl: true,
          status: true,
          codAmount: true,
          note: true,
          submittedAt: true,
          cancelledAt: true,
        },
      },
      refunds: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, amount: true, method: true, reasonKind: true, refundDate: true, actorName: true, note: true } },
      returnEntries: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, quantity: true, reasonKind: true, status: true, note: true, createdAt: true } },
      exchangeLinks: { select: { id: true, quantity: true, status: true, exchangeOrderId: true, originalLineId: true } },
      // Spec 10.5: an exchange order shows the original lines it covers.
      exchangeLinksAsNew: { select: { id: true, quantity: true, status: true, goodsReceivedAt: true } },
      paymentAssociations: {
        where: { isActive: true },
        select: { id: true, amount: true, allocatedDeduction: true, matchedBy: true, createdAt: true, courierPayment: { select: { id: true, paymentId: true, paidAt: true, amount: true, status: true } } },
      },
      originalOrder: { select: { id: true, code: true } },
      exchangeOrders: { select: { id: true, code: true, internalStatus: true, customerCollectable: true, lines: { orderBy: { position: 'asc' }, select: { id: true, sku: true, quantity: true, status: true } } } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  const relatedEntityIds = [order.id, ...order.refunds.map((refund) => refund.id)];
  const activityLogs = await prisma.activityLog.findMany({
    where: {
      OR: [
        { entityType: 'Order', entityId: order.id },
        { entityType: 'Order', entityRef: order.code },
        { entityType: 'Refund', entityId: { in: relatedEntityIds.slice(1) } },
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      module: true,
      action: true,
      entityType: true,
      entityRef: true,
      reason: true,
      beforeData: true,
      afterData: true,
      actorName: true,
      isSystem: true,
      createdAt: true,
    },
  });
  return { ...order, activityLogs };
}

type OrderListFilters = {
  q?: string;
  status?: OrderInternalStatus | 'ALL';
  statuses?: OrderInternalStatus[];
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
};

/** Orders whose entire active quantity is currently covered by unreserved stock. */
async function preOrderIdsByAvailability(availability: 'AVAILABLE' | 'UNAVAILABLE'): Promise<string[]> {
  const shortagePredicate = availability === 'AVAILABLE'
    ? Prisma.sql`NOT EXISTS`
    : Prisma.sql`EXISTS`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT o.id AS id
    FROM \`Order\` AS o
    WHERE o.internalStatus = 'PRE_ORDER'
      AND EXISTS (
        SELECT 1 FROM \`OrderLine\` AS activeLine
        WHERE activeLine.orderId = o.id AND activeLine.status <> 'CANCELLED'
      )
      AND ${shortagePredicate} (
        SELECT 1
        FROM \`OrderLine\` AS shortageLine
        LEFT JOIN InventoryStockBalance AS balance
          ON balance.stockItemId = shortageLine.stockItemId AND balance.storeId = o.storeId
        WHERE shortageLine.orderId = o.id
          AND shortageLine.status <> 'CANCELLED'
          AND COALESCE(balance.onHand - balance.reserved, 0)
              + CASE WHEN o.stockReservationHeld = TRUE THEN shortageLine.quantity ELSE 0 END
              < shortageLine.quantity
      )
  `);
  return rows.map((row) => row.id);
}

/** Orders on either side of an active exchange with original goods outstanding. */
async function outstandingExchangeOrderIds(): Promise<string[]> {
  const links = await prisma.exchangeLink.findMany({
    where: { status: { not: 'CANCELLED' }, exchangeOrderId: { not: null } },
    select: { originalOrderId: true, exchangeOrderId: true, quantity: true, goodsReceivedQuantity: true, goodsReceivedAt: true },
  });
  const ids = new Set<string>();
  for (const link of links) {
    // Historical receipts used the timestamp alone as a full receipt.
    const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0 ? link.quantity : link.goodsReceivedQuantity;
    if (received >= link.quantity) continue;
    ids.add(link.originalOrderId);
    if (link.exchangeOrderId) ids.add(link.exchangeOrderId);
  }
  return [...ids];
}

/** Shared predicate so the list and its status counts can never diverge. */
async function orderListConditions(params: OrderListFilters, includeStatus: boolean): Promise<Prisma.OrderWhereInput[]> {
  const conditions: Prisma.OrderWhereInput[] = [];
  if (params.storeId) conditions.push({ storeId: params.storeId });
  else if (params.storeIds && params.storeIds.length > 0) conditions.push({ storeId: { in: params.storeIds } });
  if (includeStatus) {
    if (params.statuses && params.statuses.length > 0) conditions.push({ internalStatus: { in: params.statuses } });
    else if (params.status && params.status !== 'ALL') conditions.push({ internalStatus: params.status });
  }
  if (params.lineStatus) {
    const quantityMatch: Prisma.OrderLineWhereInput = params.lineStatus === 'RETURNED'
      ? { OR: [{ status: 'RETURNED' }, { restockedQuantity: { gt: 0 } }] }
      : params.lineStatus === 'DAMAGED'
        ? { OR: [{ status: 'DAMAGED' }, { damagedQuantity: { gt: 0 } }] }
        : { status: params.lineStatus };
    conditions.push({ lines: { some: quantityMatch } });
  }
  if (params.courierStatus) conditions.push({ courierStatus: params.courierStatus as never });
  if (params.settlement) conditions.push({ settlementStatus: params.settlement as never });
  if (params.channel) conditions.push({ channel: params.channel as never });
  if (params.customerName) conditions.push({ customerName: { contains: params.customerName } });
  if (params.district) conditions.push({ deliveryDistrict: { contains: params.district } });
  if (params.isExchange === 'yes') conditions.push({ isExchange: true });
  if (params.isExchange === 'no') conditions.push({ isExchange: false });
  if (params.courierProvider) conditions.push({ consignment: { provider: params.courierProvider } });
  // Payment status is about the courier payout, not the customer's balance.
  if (params.paymentStatus === 'PENDING') conditions.push({ settlementStatus: { in: ['UNSETTLED', 'IN_PAYMENT'] } });
  if (params.paymentStatus === 'UNPAID') conditions.push({ settlementStatus: 'UNSETTLED' });
  if (params.paymentStatus === 'PAID') conditions.push({ settlementStatus: 'SETTLED' });
  if (params.product) {
    conditions.push({
      lines: {
        some: {
          OR: [
            { productTitle: { contains: params.product } },
            { sku: { contains: params.product } },
            { variantLabel: { contains: params.product } },
          ],
        },
      },
    });
  }
  if (params.from) conditions.push({ orderDate: { gte: new Date(`${params.from}T00:00:00.000Z`) } });
  if (params.to) conditions.push({ orderDate: { lte: new Date(`${params.to}T23:59:59.999Z`) } });
  if (params.preorderAvailability) {
    conditions.push({ id: { in: await preOrderIdsByAvailability(params.preorderAvailability) } });
  }
  if (params.q) {
    const digits = params.q.replace(/[^\d]/g, '');
    conditions.push({
      OR: [
        { code: { contains: params.q } },
        { customerName: { contains: params.q } },
        { customerPhone: { contains: params.q } },
        { customerAltPhone: { contains: params.q } },
        { consignment: { trackingCode: { contains: params.q } } },
        // Normalised digit variants catch "+880 1711-223344" typed as "01711223344".
        ...(digits.length >= 3
          ? [
              { customerPhone: { contains: digits } },
              { customerAltPhone: { contains: digits } },
              { consignment: { trackingCode: { contains: digits } } },
            ]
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
    case 'pending_inspection':
      conditions.push({ lines: { some: { inspectionStatus: { in: ['PENDING', 'PARTIALLY_INSPECTED'] } } } });
      break;
    case 'delivery_attention':
      conditions.push({ attentionNeeded: true });
      break;
    default:
      break;
  }
  return conditions;
}

/**
 * "The order I typed" comes first.
 *
 * Staff paste a phone number, an order number or a courier consignment into the
 * same box, and a plain `contains` search mixes an exact order code in among
 * fuzzy name matches. When the search text matches a row exactly — order code,
 * phone (with or without the +880/0 prefix), alternative phone or consignment
 * tracking code — that hit is ranked above the contains matches; everything
 * else keeps newest-first. Only the requested page is reordered, so a result
 * cannot jump between pages.
 */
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
  const preOrders = rows.filter((row) => row.internalStatus === 'PRE_ORDER');
  const availabilityByStore = new Map<string, Map<string, { onHand: number; reserved: number; available: number; damaged: number; pendingInspection: number }>>();
  await Promise.all([...new Set(preOrders.map((row) => row.store.id))].map(async (storeId) => {
    const ids = [...new Set(preOrders.filter((row) => row.store.id === storeId).flatMap((row) => row.lines.map((line) => line.stockItemId)))];
    availabilityByStore.set(storeId, await getAvailability(storeId, ids));
  }));
  const enrichedRows: OrderListRow[] = rows.map((row) => {
    if (row.internalStatus !== 'PRE_ORDER') return { ...row, preOrderAvailability: null };
    const availability = availabilityByStore.get(row.store.id);
    const covered = row.lines
      .filter((line) => line.status !== 'CANCELLED')
      .every((line) => (availability?.get(line.stockItemId)?.available ?? 0) + (row.stockReservationHeld ? line.quantity : 0) >= line.quantity);
    return { ...row, preOrderAvailability: covered ? 'AVAILABLE' : 'UNAVAILABLE' };
  });
  if (!params.q) return { rows: enrichedRows, total };
  const ranked = enrichedRows
    .map((row, index) => ({ row, index, rank: exactMatchRank(row, params.q!) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.row);
  return { rows: ranked, total };
}

/**
 * Counts for the summary indicators and quick filters (spec 7.1).
 *
 * They honour the current search and filters but ignore the status filter
 * itself — otherwise every other chip would read zero the moment one is picked.
 */
export async function orderStatusCountsFor(params: OrderListFilters): Promise<Record<string, number>> {
  const where: Prisma.OrderWhereInput = { AND: await orderListConditions(params, false) };
  const groups = await prisma.order.groupBy({ by: ['internalStatus'], where, _count: { _all: true } });
  return Object.fromEntries(groups.map((group) => [group.internalStatus, group._count._all]));
}

/** Convenience summary numbers for the list page header. */
export async function orderStatusCounts(storeId: string | null): Promise<Record<string, number>> {
  const groups = await prisma.order.groupBy({
    by: ['internalStatus'],
    where: storeId ? { storeId } : {},
    _count: { _all: true },
  });
  return Object.fromEntries(groups.map((group) => [group.internalStatus, group._count._all]));
}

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
  await recalculateOrderProfitLoss(tx, orderId);
}

/** Recomputes and persists the order-level profit/loss snapshot (Financial Summary spec). */
export async function recalculateOrderProfitLoss(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      channel: true,
      collectedAmount: true,
      amountPaid: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      refundedAmount: true,
      lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
    },
  });
  if (!order) return;
  const snapshot = computeOrderProfitSnapshot(order);
  await tx.order.update({
    where: { id: orderId },
    data: {
      profitLossResolved: snapshot.resolved,
      profitLossAmount: snapshot.profitLossAmount,
      resolvedLineItemCost: snapshot.resolvedLineItemCost,
    },
  });
}

/** Records the amount collected for a delivered order (COD reconciliation). */
export async function recordCollectedAmount(user: SessionUser, orderId: string, amount: string, note?: string | null): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, customerCollectable: true, collectedAmount: true, refundedAmount: true, internalStatus: true },
    });
    if (!order) throw new NotFoundError('Order');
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
    await recalculateOrderProfitLoss(tx, orderId);
  });
}

/** Records a courier delivery report without changing internal or line outcomes. */
export async function applyCourierDeliveryPolicy(
  tx: Tx,
  orderId: string,
  courierStatus: 'DELIVERED' | 'PARTIAL_DELIVERED' | 'RETURNED',
  detail: { providerName: string; rawStatus: string; note?: string | null },
): Promise<void> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      internalStatus: true,
      attentionNeeded: true,
      version: true,
      lines: { select: { status: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');

  const lineStatuses = order.lines.filter((line) => line.status !== 'CANCELLED').map((line) => line.status);
  const uniqueStatuses = new Set(lineStatuses);
  const outcomesMatch = courierStatus === 'DELIVERED'
    ? lineStatuses.length > 0 && lineStatuses.every((status) => status === 'DELIVERED')
    : courierStatus === 'PARTIAL_DELIVERED'
      ? uniqueStatuses.size === 2 && uniqueStatuses.has('DELIVERED') && uniqueStatuses.has('DISPATCHED')
      : lineStatuses.length > 0 && lineStatuses.every((status) => status === 'RETURNED' || status === 'DAMAGED');
  const receipts = await linkedReceiptRequirements(tx, order.id);
  const hasOutstandingReceipts = receipts.returnUnits > 0 || receipts.exchangeUnits > 0;
  const needsReview = !outcomesMatch || hasOutstandingReceipts;
  const reason = needsReview
    ? `${detail.providerName} reports ${courierStatus.replaceAll('_', ' ').toLowerCase()}, but quantity outcomes or linked receipts still need review${hasOutstandingReceipts ? ` (${receipts.returnUnits} return, ${receipts.exchangeUnits} exchange unit(s) outstanding)` : ''}.`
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

  const notification = {
    code: 'COURIER_DELIVERY_ATTENTION',
    title: `Review courier delivery · ${order.code}`,
    body: reason,
    severity: 'WARNING' as const,
    storeId: order.storeId,
    orderId: order.id,
    entityType: 'Order',
    entityId: order.id,
    link: `/orders/${order.id}`,
  };
  if (needsReview) {
    for (const requiredPermission of ['orders.dispatch', 'returns.manage', 'returns.inspect']) {
      await raiseNotificationTx(tx, { ...notification, requiredPermission });
    }
  }

  await tx.orderDeliveryLog.create({
    data: {
      orderId: order.id,
      event: 'COURIER_DELIVERY_RECONCILIATION',
      detail: `${detail.rawStatus}${detail.note ? ` · ${detail.note}` : ''}`.slice(0, 1000),
      actorName: detail.providerName,
      isSystem: true,
    },
  });
  await recordActivity(tx, null, {
    module: 'orders',
    action: 'COURIER_DELIVERY_RECONCILIATION',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    beforeData: { internalStatus: order.internalStatus, attentionNeeded: order.attentionNeeded },
    afterData: {
      internalStatus: order.internalStatus,
      attentionNeeded: order.attentionNeeded || needsReview,
      courierStatus,
      lineOutcomesChanged: false,
      linkedReceiptsOutstanding: receipts,
    },
  });
}

/** Used by courier webhooks & sync: apply the courier status without touching internal status. */
export async function setCourierStatusFromProvider(
  tx: Tx | PrismaClient,
  orderId: string,
  courierStatus: CourierStatus,
  detail: { note?: string | null; actorName?: string; isSystem?: boolean; trackingCode?: string | null; consignmentStatus?: string | null },
): Promise<{ changed: boolean; needsSync: boolean }> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, code: true, courierStatus: true, internalStatus: true } });
  if (!order) throw new NotFoundError('Order');
  const next = courierStatus;
  const changed = order.courierStatus !== next;
  // The courier dimension never completes the internal one. Flag only when
  // the reported courier state conflicts with the business's current outcome;
  // a matched Delivered/Delivered pair needs no reconciliation warning.
  const courierFinal = ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED'].includes(courierStatus);
  const internalClosed = ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'PARTIALLY_EXCHANGED', 'CANCELLED'].includes(order.internalStatus);
  const courierMatchesInternal =
    (courierStatus === 'DELIVERED' && order.internalStatus === 'DELIVERED') ||
    (courierStatus === 'PARTIAL_DELIVERED' && order.internalStatus === 'PARTIALLY_DELIVERED') ||
    (courierStatus === 'RETURNED' && ['RETURNED', 'DAMAGED'].includes(order.internalStatus)) ||
    (courierStatus === 'CANCELLED' && order.internalStatus === 'CANCELLED');
  const needsSync = changed && (courierFinal ? !courierMatchesInternal : internalClosed);
  await tx.order.update({
    where: { id: orderId },
    data: {
      courierStatus: next,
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
  }
  // A courier delivery never silently completes the internal dimension.
  return { changed, needsSync };
}

export { ORDER_LIST_SELECT };
export type { OrderListRow as OrderListRecord };
export { rowTotalUnits };

function rowTotalUnits(row: OrderListRow): number {
  return row.lines.reduce((total, line) => total + line.quantity, 0);
}

/**
 * Permanently removes a cancelled order.
 *
 * Two guards, both deliberate. The order must already be cancelled — a live order
 * has stock reserved against it, so deleting it would leak a reservation. And the
 * customer record is never touched: an order is a document about a sale, not the
 * person who bought.
 *
 * Nothing else is assumed: payment, refund and return history make the order part
 * of the books, so an order with any of those stays put and is archived by its
 * status instead.
 */
export async function deleteCancelledOrder(user: SessionUser, input: { orderId: string; reason: string }): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        internalStatus: true,
        customerId: true,
        customerName: true,
        customerCollectable: true,
        collectedAmount: true,
        consignment: { select: { id: true } },
        _count: { select: { refunds: true, returnEntries: true, paymentAssociations: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order’s store.');
    if (order.internalStatus !== 'CANCELLED') {
      throw new DomainError('Only a cancelled order can be deleted. Cancel it first.', 'NOT_CANCELLED');
    }
    const collected = dec(order.collectedAmount ?? 0);
    if (collected.greaterThan(0) || order._count.refunds > 0) {
      throw new DomainError('This order has payments or refunds recorded, so it cannot be deleted. Keep it cancelled instead.', 'HAS_MONEY');
    }
    if (order._count.returnEntries > 0) {
      throw new DomainError('This order has return records, so it cannot be deleted. Keep it cancelled instead.', 'HAS_RETURNS');
    }
    if (order.consignment) {
      throw new DomainError('This order has a courier consignment, so it cannot be deleted. Keep it cancelled instead.', 'HAS_CONSIGNMENT');
    }

    // The stock reservation was already released when the order was cancelled.
    await tx.order.delete({ where: { id: order.id } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_DELETED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason,
      beforeData: {
        code: order.code,
        customer: order.customerName,
        customerId: order.customerId,
        collectable: order.customerCollectable.toString(),
      },
    });
  });
}
