import 'server-only';
import { Prisma } from '@prisma/client';
import type { OrderLineStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { businessDateKey, parseBusinessDate } from '@/lib/dates';
import { isFutureBusinessDate, synchronizeHoldUntilNote } from '@/features/orders/domain/hold-until';
import { normalizePhone } from '@/lib/validation/phone';
import { canonicalDistrict } from '@/lib/geo/bd-locations';
import { getAvailability } from '@/features/inventory/server';
import { priceOrder } from '@/features/orders/domain/pricing';
import { deriveOrderStatus } from '@/features/orders/domain/status';
import { recalculateOrderFinancials, recordOrderCollection, syncOrderCollectable } from '@/features/financials/server';
import { type SessionUser } from '@/lib/auth/session';
import type { CreateOrderInput } from '@/features/orders/schemas/orders.schema';
import { normalizeDeliveryLocation } from '@/features/orders/schemas/orders.schema';
import { resolveOrderDeliveryCharge } from '@/features/orders/application/order-delivery';
import { enqueueEcommerceTrackingEvent } from '@/features/ecommerce/server';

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
        currentCost: true,
        product: { select: { title: true, productType: true } },
        variant: { select: { attributes: { select: { attributeValue: { select: { value: true } } } } } },
      },
    });
    if (stockItems.length !== input.lines.length) throw new ValidationError('One or more items are no longer available.');

    /*
     * The browser's delivery amount is a suggestion: the store's own rules are
     * applied here, inside the transaction, so the stored charge is always the
     * one the counter or storefront would quote for this store and district.
     */
    const delivery = await resolveOrderDeliveryCharge(tx, {
      user,
      storeId: input.storeId,
      district: input.deliveryDistrict,
      channel: input.channel,
      submitted: input.deliveryCharge,
      overrideRequested: input.deliveryChargeOverride === true,
      ecommerce: Boolean(ecommerce),
    });
    const totals = priceOrder({ ...input, deliveryCharge: delivery.charge });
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
              productCostSnapshot: item.currentCost ?? null,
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
      const { applyMovements } = await import('@/features/inventory/server');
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
    /*
     * The authoritative collectable amount and the money actually received are
     * separate records. A counter sale always collects the full amount at the
     * counter (Cash unless the cashier picked another method); an online order
     * records whatever advance the customer paid as one manual collection.
     */
    const collectableAmount = await syncOrderCollectable(tx, order.id);
    if (inStore) {
      await recordOrderCollection(tx, {
        orderId: order.id,
        amount: collectableAmount,
        source: 'MANUAL',
        paymentMethod: input.paymentMethod ?? 'CASH',
        collectedAt: new Date(),
        metadata: { channel: 'IN_STORE' },
        actor: { id: user.id, name: user.name },
      });
    } else if (input.amountPaid) {
      const advance = dec(input.amountPaid);
      if (advance.greaterThan(collectableAmount)) {
        throw new ValidationError('The advance cannot exceed the amount payable.', {
          amountPaid: [`At most ${collectableAmount.toFixed(2)} can be paid in advance.`],
        });
      }
      if (advance.greaterThan(0)) {
        await recordOrderCollection(tx, {
          orderId: order.id,
          amount: advance,
          source: 'MANUAL',
          paymentMethod: input.paymentMethod ?? 'CASH',
          collectedAt: new Date(),
          metadata: { advance: true },
          actor: { id: user.id, name: user.name },
        });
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
      afterData: { collectable: totals.customerCollectable.toString(), lines: input.lines.length, status, deliveryCharge: totals.deliveryCharge.toString() },
    });
    if (delivery.overridden) {
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'ORDER_DELIVERY_CHARGE_OVERRIDE',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: input.storeId,
        reason: `Delivery charge overridden from ${delivery.calculated} to ${delivery.charge}`,
        beforeData: { deliveryCharge: delivery.calculated },
        afterData: { deliveryCharge: delivery.charge },
      });
    }
    await recalculateOrderFinancials(tx, order.id);
    if (ecommerce) await enqueueEcommerceTrackingEvent(tx, order.id, 'order.created');
    return order;
  };
  return transaction ? create(transaction) : withTransaction(create);
}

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
export function resolveHoldUntil(value: string | null | undefined, existing: Date | null = null): Date | null {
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

export function holdUntilNote(note: string | null | undefined, dateKey: string | null): string | null {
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
export async function syncCustomerAddress(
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
