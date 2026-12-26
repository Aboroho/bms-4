import 'server-only';
import { Prisma } from '@prisma/client';
import type { OrderLineStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { businessDateKey, parseBusinessDate } from '@/lib/dates';
import { isFutureBusinessDate, synchronizeHoldUntilNote } from '@/features/orders/domain/hold-until';
import { normalizePhone } from '@/lib/validation/phone';
import { canonicalDistrict } from '@/lib/geo/bd-locations';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { upsertSystemOrderLabel } from '@/features/orders/application/commands/order-labels';
import { priceOrder } from '@/features/orders/domain/pricing';
import { deriveOrderStatus } from '@/features/orders/domain/status';
import { recalculateOrderFinancials, recordOrderCollection, syncOrderCollectable } from '@/features/financials/server';

import type { CreateOrderInput } from '@/features/orders/schemas/orders.schema';
import { normalizeDeliveryLocation } from '@/features/orders/schemas/orders.schema';
import { resolveOrderDeliveryCharge } from '@/features/orders/application/order-delivery';
import { enqueueEcommerceTrackingEvent } from '@/features/ecommerce/server';
import { can, canInStore } from '@/lib/auth/authorize';
import { ORDER_CHANNEL_LABELS, ORDER_CHANNEL_PERMISSIONS } from '@/features/orders/domain/channels';
import { type SessionUser } from '@/lib/auth/session';

export type EcommerceOrderCreateContext = {
  /** Derived from the authenticated Ecommerce API credential; never from the request body. */
  siteId: string;
  customerAccountId?: string | null;
  requestHash?: string | null;
  externalOrderId?: string | null;
  isTest?: boolean;
  paymentMethod?: 'COD' | 'BKASH' | 'SSLCOMMERZ';
  paymentStatus?: 'UNPAID' | 'PENDING';
};

export async function createOrder(
  user: SessionUser,
  rawInput: CreateOrderInput,
  transaction?: Tx,
  ecommerce?: EcommerceOrderCreateContext,
): Promise<{ id: string; code: string }> {
  if (ecommerce && rawInput.channel !== 'WEBSITE') {
    throw new ValidationError('Ecommerce orders must use the Website channel.');
  }
  requireChannelDetails(rawInput);
  const input = normalizeDeliveryLocation(rawInput);
  const create = async (tx: Tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'order.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true, deletedAt: true } });
    if (!store || !store.isActive || store.deletedAt) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });
    /*
     * The store has to be one this user may take orders from. The general
     * UserStore scope is deliberately not consulted: it drives inventory,
     * purchases and transfers, not order creation.
     */
    const scopes = await resolveStoreScopes(user);
    if (!scopes.orderStoreIds.includes(input.storeId)) {
      throw new ForbiddenError('You are not assigned to that store for order creation.');
    }
    /*
     * Channel capability, checked against the TARGET store (never the header's
     * selected store) and only after the assignment above: every creation that
     * does not arrive through an authenticated Ecommerce site — the dashboard
     * form, the API action and exchange replacements alike — must hold the
     * channel's own permission (`orders.create.facebook`, …) in that store.
     * Hiding options in the browser is never the enforcement; a modified
     * request lands here.
     *
     * Ecommerce placements are the one exception: the site credential is the
     * authority, the channel is forced to WEBSITE by the context check at the
     * top of this command, and no dashboard permission is consulted. Manual
     * WEBSITE entry is therefore possible only for holders of
     * `orders.create.website`, while storefront orders keep flowing through
     * the integration exactly as before.
     */
    if (!ecommerce && !canInStore(user, input.storeId, ORDER_CHANNEL_PERMISSIONS[input.channel])) {
      throw new ForbiddenError(`You do not have permission to create ${ORDER_CHANNEL_LABELS[input.channel]} orders at this store.`);
    }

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
    /*
     * §9: availability is recalculated here, inside the transaction, from the
     * two scopes that matter — the selected store alone, and the deduplicated
     * union of every store this user may draw from. Nothing the client sent is
     * trusted, and the union never widens through the general UserStore scope.
     */
    const lineItemIds = input.lines.map((line) => line.stockItemId);
    const [selectedRows, visibleRows] = await Promise.all([
      tx.inventoryBalance.findMany({
        where: { stockItemId: { in: lineItemIds }, storeId: input.storeId, bucket: 'AVAILABLE' },
        select: { stockItemId: true, quantity: true },
      }),
      scopes.visibleStoreIds.length > 0
        ? tx.inventoryBalance.findMany({
            where: { stockItemId: { in: lineItemIds }, storeId: { in: scopes.visibleStoreIds }, bucket: 'AVAILABLE' },
            select: { stockItemId: true, quantity: true },
          })
        : Promise.resolve([]),
    ]);
    const selectedAvailable = new Map<string, number>();
    for (const row of selectedRows) selectedAvailable.set(row.stockItemId, row.quantity);
    const visibleAvailable = new Map<string, number>();
    for (const row of visibleRows) {
      visibleAvailable.set(row.stockItemId, (visibleAvailable.get(row.stockItemId) ?? 0) + row.quantity);
    }
    const shortLines = inStore
      ? []
      : input.lines.filter((line) => line.quantity > (selectedAvailable.get(line.stockItemId) ?? 0));
    const combinedShortLines = inStore
      ? []
      : input.lines.filter((line) => line.quantity > (visibleAvailable.get(line.stockItemId) ?? 0));
    const anyShort = shortLines.length > 0;
    const anyCombinedShort = combinedShortLines.length > 0;
    const explicitStatus = input.initialStatus ?? 'PENDING';

    const requestedStatus: OrderLineStatus = inStore
      ? 'DELIVERED'
      : initialStatus === 'ON_HOLD'
        ? 'ON_HOLD'
        : initialStatus === 'PRE_ORDER'
          ? 'PRE_ORDER'
          : 'PENDING';

    /*
     * Whole-order default (spec 9.2). All initial lines share one status:
     *   - nothing short            -> the existing default, unchanged
     *   - short here, coverable    -> On hold + "Store transfer requested"
     *   - short everywhere visible -> Pre-order, and no transfer label, because
     *     a transfer from another permitted store would not help
     * An explicit Pre-order always stays a Pre-order with no label, and an
     * explicit On hold keeps the existing On hold rules.
     */
    let lineStatus: OrderLineStatus;
    let transferRequested = false;
    if (inStore) {
      lineStatus = 'DELIVERED';
    } else if (!anyShort) {
      lineStatus = requestedStatus;
    } else if (explicitStatus === 'PRE_ORDER') {
      lineStatus = 'PRE_ORDER';
    } else if (anyCombinedShort) {
      lineStatus = explicitStatus === 'ON_HOLD' ? 'ON_HOLD' : 'PRE_ORDER';
    } else {
      lineStatus = 'ON_HOLD';
      transferRequested = true;
    }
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

    /*
     * The transfer label is a request for attention, not a transfer: it is
     * raised only when another permitted store actually holds enough Available
     * stock to cover the shortage, and it is idempotent per order.
     */
    if (transferRequested) {
      await upsertSystemOrderLabel(tx, { orderId: order.id, text: 'Store transfer requested', type: 'attention' });
    }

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

    if (anyShort) {
      // The alert is raised either way: staff need to know the promise is short
      // whether the order opened as a Pre-order or was parked On hold. The
      // wording separates "covered by another permitted store" from "short
      // everywhere this user can see".
      const shortSkus = shortLines.map((line) => stockItems.find((item) => item.id === line.stockItemId)?.sku ?? 'item').join(', ');
      const detail = transferRequested
        ? `Opened on hold: ${shortSkus} exceed available stock at this store, but another permitted store can cover them. Nothing was reserved.`
        : `Opened${lineStatus === 'PRE_ORDER' ? ' as a pre-order' : ' on hold'}: ${shortSkus} exceed available stock. Nothing was reserved.`;
      await tx.orderDeliveryLog.create({
        data: {
          orderId: order.id,
          event: 'PRE_ORDER_SHORTAGE',
          detail,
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
      reason: anyShort
        ? transferRequested
          ? 'Created on hold — stock available in another permitted store'
          : status === 'ON_HOLD'
            ? 'Created on hold (stock short)'
            : 'Created as a pre-order (stock short)'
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
