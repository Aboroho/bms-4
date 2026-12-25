import 'server-only';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';

import type { PermissionKey } from '@/lib/permissions';
import { canonicalDistrict } from '@/lib/geo/bd-locations';
import { isAggregateStockSufficient, storefrontOrderStatus } from '@/features/ecommerce/domain/policies/store.policy';
import { priceOrder } from '@/features/orders/shared';
import { createOrder, type EcommerceOrderCreateContext } from '@/features/orders/server';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { EcommerceBkashCheckoutInput, EcommercePlaceOrderInput, EcommerceSslcommerzCheckoutInput } from '@/features/ecommerce/schemas/ecommerce.schema';
import { stableEcommercePurchaseEventId } from '../../domain/purchase-event';
import { getAggregatedAvailability, requireSiteConfig } from '../queries/public-catalogue';
import type { EcommerceCustomerIdentity } from '../commands/cart';
import { getPurchasableItems, resolveEcommerceCoupon } from '../queries/public-offers';
import { connectedOrderStore, storeDeliveryQuoteForSite } from '../queries/site-delivery';
import { isCodEnabledForSite } from '../store-payments';
import type { SessionUser } from '@/lib/auth/session';

export async function placeEcommerceOrder(
  context: EcommerceApiContext,
  input: EcommercePlaceOrderInput | Omit<EcommerceBkashCheckoutInput, 'returnUrl'> | Omit<EcommerceSslcommerzCheckoutInput, 'returnUrl'>,
  idempotencyKey: string,
  customer?: EcommerceCustomerIdentity | null,
  options: { allowPendingBkash?: boolean; allowPendingGateway?: boolean; deferPurchaseTracking?: boolean } = {},
) {
  const paymentMethod = input.paymentMethod ?? 'COD';
  if (paymentMethod === 'BKASH' && !options.allowPendingBkash) {
    throw new ValidationError('Use POST /payments/bkash to start a bKash checkout.');
  }
  if (paymentMethod === 'SSLCOMMERZ' && !options.allowPendingGateway) {
    throw new ValidationError('Use POST /payments/sslcommerz to start an SSLCommerz checkout.');
  }
  if ((paymentMethod === 'BKASH' || paymentMethod === 'SSLCOMMERZ') && context.isTest) {
    throw new ValidationError('Online payments cannot be started with a temporary test credential.');
  }
  const normalizedInput = {
    ...input,
    deliveryDistrict: canonicalDistrict(input.deliveryDistrict),
  };
  const requestHash = requestDigest({ order: normalizedInput, customerAccountId: customer?.accountId ?? null });
  const scopedKey = scopedOrderIdempotencyKey(context.siteId, idempotencyKey);

  const createOrReplay = async () => withTransaction(async (tx) => {
    const existing = await tx.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('This Idempotency-Key was already used with a different order request.');
      if (!existing.orderId) throw new ConflictError('The original order request is still being processed. Retry shortly.');
      const order = await tx.order.findFirst({
        where: { id: existing.orderId, ecommerceOrder: { siteId: context.siteId, customerAccountId: customer?.accountId ?? null } },
        select: { id: true, code: true, status: true, courierStatus: true, collectable: { select: { amount: true } }, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } }, ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } } },
      });
      if (!order) throw new NotFoundError('Order');
      const replayCurrency = context.site.configuration?.currency ?? 'BDT';
      return formatOrderFromTransaction(order, replayCurrency, input.purchaseEventId ?? stableEcommercePurchaseEventId(order.id), 'COD', 'UNPAID', context.site.configuration?.preorderMessage ?? null);
    }

    const config = requireSiteConfig(context);
    if (paymentMethod === 'COD' && !(await isCodEnabledForSite(context))) throw new ValidationError('Cash on delivery is not enabled for this storefront.');
    if (!customer && !config.guestCheckoutEnabled) throw new ValidationError('Sign in to a customer account before checking out.');
    const binding = connectedOrderStore(context);
    // Least-privilege order/stock roles on every ASSOCIATED store of this site —
    // the order is still created in the order-creation store, but the existing
    // createOrder workflow must see associated-store Available stock to raise
    // the existing "Store transfer requested" label in the short-here-coverable-
    // elsewhere case. No store outside this site's associations is ever visible.
    const associatedStoreIds = [...new Set([binding.storeId, ...context.site.stores.filter((entry) => entry.store.isActive).map((entry) => entry.storeId)])];
    const actor = apiActor(context.site, associatedStoreIds, customer?.accountId, customer?.name);

    await tx.ecommerceIdempotencyRecord.create({ data: { siteId: context.siteId, key: idempotencyKey, requestHash } });
    const purchased = await getPurchasableItems(tx, context, input.items);
    /*
     * §3 concurrency safety: the aggregate sufficiency check runs INSIDE this
     * transaction with the associated stores' Available balance rows locked
     * (SELECT … FOR UPDATE), so two simultaneous checkouts serialize on the
     * same stock and can never both pass the check against the same units.
     */
    const associatedIds = context.site.stores.filter((entry) => entry.store.isActive).map((entry) => entry.storeId);
    const lockStoreIds = associatedIds.length ? associatedIds : [binding.storeId];
    const lockItemIds = purchased.map((item) => item.stockItemId);
    if (lockItemIds.length && lockStoreIds.length) {
      await tx.$queryRaw`SELECT "id" FROM "InventoryBalance" WHERE "stockItemId" IN (${Prisma.join(lockItemIds)}) AND "storeId" IN (${Prisma.join(lockStoreIds)}) AND "bucket" = 'AVAILABLE' ORDER BY "stockItemId" ASC, "bucket" ASC, "storeId" ASC NULLS LAST FOR UPDATE`;
    }
    const aggregateAvailability = await getAggregatedAvailability(tx, context, lockItemIds);
    if (!config.allowLowStockOrders && !isAggregateStockSufficient(purchased, aggregateAvailability)) {
      throw new ValidationError('One or more items do not have enough aggregate Available stock for this storefront.', {
        items: ['Low-aggregate-stock orders are disabled for this site'],
      });
    }
    const linePricing = purchased.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice }));
    const subtotal = priceOrder({ lines: linePricing });
    const coupon = input.couponCode ? await resolveEcommerceCoupon(tx, context, input.couponCode, subtotal.customerCollectable) : null;
    /*
     * Delivery is always recalculated here, server-side, from the connected
     * store's current configuration and the district in this request. A quote the
     * storefront may have shown earlier is not authoritative: if the store's
     * rates changed in between, this is the amount the order is created with.
     */
    const deliveryQuote = await storeDeliveryQuoteForSite(context, normalizedInput.deliveryDistrict, tx);
    const deliveryCharge = deliveryQuote.deliveryCharge;
    const stockItems = purchased.map((item) => ({ stockItemId: item.stockItemId, quantity: item.quantity, unitPrice: item.unitPrice }));
    const createInput = {
      storeId: binding.storeId,
      channel: 'WEBSITE' as const,
      orderDate: '',
      customerId: customer?.customerId ?? null,
      customerName: customer?.name ?? input.customerName,
      customerPhone: customer?.phone ?? input.customerPhone,
      customerAltPhone: customer?.altPhone ?? input.customerAltPhone ?? null,
      deliveryAddress: input.deliveryAddress,
      deliveryDistrict: normalizedInput.deliveryDistrict,
      deliveryUpazila: input.deliveryUpazila ?? null,
      deliveryNote: input.deliveryNote ?? null,
      saveCustomer: false,
      internalNote: null,
      courierNote: null,
      lines: stockItems.map((item) => ({ stockItemId: item.stockItemId, quantity: item.quantity, unitPrice: item.unitPrice, discountType: null, discountValue: null })),
      initialStatus: 'PENDING' as const,
      /// Recorded as the order's historical charge; never re-derived later.
      deliveryCharge,
      /// The storefront cannot submit an override: the server value stands.
      deliveryChargeOverride: false,
      orderDiscountType: coupon?.discountType ?? null,
      orderDiscountValue: coupon?.discountValue ?? null,
      amountPaid: null,
      idempotencyKey: scopedKey,
    };
    const ecommerceContext: EcommerceOrderCreateContext = {
      siteId: context.siteId,
      customerAccountId: customer?.accountId ?? null,
      requestHash,
      externalOrderId: input.externalOrderId ?? null,
      isTest: context.isTest,
      paymentMethod,
      paymentStatus: paymentMethod === 'COD' ? 'UNPAID' : 'PENDING',
    };
    const created = await createOrder(actor, createInput, tx, ecommerceContext);
    if (coupon) await consumeEcommerceCoupon(tx, context, coupon);
    const order = await tx.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { id: true, code: true, status: true, courierStatus: true, collectable: { select: { amount: true } }, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } }, ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } } },
    });
    await tx.ecommerceIdempotencyRecord.update({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } }, data: { orderId: created.id } });
    return formatOrderFromTransaction(order, config.currency, input.purchaseEventId ?? stableEcommercePurchaseEventId(order.id), 'COD', 'UNPAID', config.preorderMessage ?? null);
  });

  let result: Awaited<ReturnType<typeof createOrReplay>>;
  try {
    result = await createOrReplay();
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const existing = await prisma.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('This Idempotency-Key was already used with a different order request.');
      if (existing.orderId) {
        const order = await getSafeOrder(existing.orderId, context.siteId, customer?.accountId);
        return { ...order, purchaseEventId: input.purchaseEventId ?? stableEcommercePurchaseEventId(existing.orderId) };
      }
    }
    throw error;
  }

  // Server-side Purchase delivery is best-effort and isolated from the order
  // transaction. Playground/test credentials never emit live provider events.
  if (!context.isTest && paymentMethod === 'COD' && !options.deferPurchaseTracking) {
    try {
      const { enqueueEcommercePurchaseEvent } = await import('@/features/ecommerce/application/event-tracking');
      await enqueueEcommercePurchaseEvent(context, result.id, result.purchaseEventId);
    } catch (error) {
      console.error('[ecommerce-tracking] Purchase mapping/enqueue failed', error instanceof Error ? error.name : 'UnknownError');
    }
  }
  return result;
}

export function apiActor(site: { id: string; name: string }, stores: string[], actorId?: string | null, actorName?: string): SessionUser {
  return {
    id: actorId ?? `ecommerce:${site.id}`.slice(0, 60),
    name: (actorName ?? `${site.name} Ecommerce API`).slice(0, 150),
    email: '',
    username: 'ecommerce-api',
    phone: null,
    image: null,
    isSuperAdmin: false,
    globalRoleId: 'ecommerce-api',
    globalRoleName: 'Ecommerce API',
    globalPermissions: new Set<PermissionKey>([
      'products.lookup',
      'customers.lookup',
      'customers.view',
      'customers.create',
      'customers.edit',
    ]),
    storeRoles: stores.map((storeId) => ({
      storeId,
      roleId: 'ecommerce-api',
      roleName: 'Ecommerce API',
      permissions: new Set<PermissionKey>([
        'orders.view',
        'orders.create',
        'orders.cancel',
        'inventory.stock.view',
      ]),
    })),
    activeStoreId: stores[0] ?? null,
    mustChangePassword: false,
    themePreference: null,
  };
}

export const publicOrderStatus = storefrontOrderStatus;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
}

function requestDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function scopedOrderIdempotencyKey(siteId: string, clientKey: string): string {
  return `ec_${sha256(`${siteId}\0${clientKey}`).slice(0, 60)}`;
}

export function preorderMessageFor(configuration: { preorderMessage?: string | null } | null | undefined): string {
  return configuration?.preorderMessage?.trim()
    || 'This item is available for pre-order. We will confirm your order and expected delivery time shortly.';
}

export function publicOrderShape(order: {
  id: string;
  code: string;
  status: string;
  courierStatus: string;
  /// The authoritative collectable amount (OrderCollectable); never a cached Order column.
  collectable: { amount: Prisma.Decimal | string | number } | null;
  deliveryCharge: Prisma.Decimal | string | number;
  createdAt: Date;
  ecommerceOrder?: { paymentMethod: string; paymentStatus: string } | null;
  lines: Array<{ id: string; productTitle: string; variantLabel: string | null; sku: string; quantity: number; unitPrice: Prisma.Decimal | string | number; lineTotal: Prisma.Decimal | string | number; status?: string }>;
  consignment?: { provider: string; trackingCode: string | null; trackingUrl: string | null } | null;
}, options?: { preorderMessage?: string | null }) {
  return {
    id: order.id,
    code: order.code,
    status: publicOrderStatus(order.status),
    ...(order.status === 'PRE_ORDER' || order.lines.some((line) => line.status === 'PRE_ORDER')
      ? { preorderMessage: preorderMessageFor({ preorderMessage: options?.preorderMessage ?? null }) }
      : {}),
    courierStatus: order.courierStatus,
    paymentMethod: order.ecommerceOrder?.paymentMethod ?? 'COD',
    paymentStatus: order.ecommerceOrder?.paymentStatus ?? 'UNPAID',
    customerCollectable: String(order.collectable?.amount ?? '0.00'),
    deliveryCharge: String(order.deliveryCharge),
    createdAt: order.createdAt.toISOString(),
    items: order.lines.map((line) => ({
      id: line.id,
      title: line.productTitle,
      variant: line.variantLabel,
      sku: line.sku,
      quantity: line.quantity,
      unitPrice: String(line.unitPrice),
      lineTotal: String(line.lineTotal),
      ...(line.status ? { status: publicOrderStatus(line.status) } : {}),
    })),
    ...(order.consignment ? { tracking: { provider: order.consignment.provider, trackingCode: order.consignment.trackingCode, trackingUrl: order.consignment.trackingUrl } } : {}),
  };
}

export async function getSafeOrder(orderId: string, siteId: string, customerAccountId?: string) {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      ecommerceOrder: {
        siteId,
        ...(customerAccountId ? { customerAccountId } : {}),
      },
    },
    select: {
      id: true,
      code: true,
      status: true,
      courierStatus: true,
      collectable: { select: { amount: true } },
      deliveryCharge: true,
      createdAt: true,
      lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } },
      consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } },
      ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return publicOrderShape(order);
}

async function consumeEcommerceCoupon(tx: Tx, context: EcommerceApiContext, coupon: { id: string; maxUses: number | null }) {
  const now = new Date();
  const result = await tx.ecommerceCoupon.updateMany({
    where: {
      id: coupon.id,
      siteId: context.siteId,
      isActive: true,
      ...(coupon.maxUses === null ? {} : { usageCount: { lt: coupon.maxUses } }),
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ],
    },
    data: { usageCount: { increment: 1 } },
  });
  if (result.count !== 1) throw new ConflictError('This coupon is no longer available.');
}

function formatOrderFromTransaction(order: {
  id: string;
  code: string;
  status: string;
  courierStatus: string;
  collectable: { amount: Prisma.Decimal } | null;
  deliveryCharge: Prisma.Decimal;
  createdAt: Date;
  lines: Array<{ id: string; productTitle: string; variantLabel: string | null; sku: string; quantity: number; unitPrice: Prisma.Decimal; lineTotal: Prisma.Decimal; status: string }>;
  consignment: { provider: string; trackingCode: string | null; trackingUrl: string | null } | null;
  ecommerceOrder?: { paymentMethod: string; paymentStatus: string } | null;
}, currency: string, purchaseEventId: string, paymentMethod: 'COD' | 'BKASH' | 'SSLCOMMERZ' = 'COD', paymentStatus: 'UNPAID' | 'PENDING' = 'UNPAID', preorderMessage?: string | null) {
  return { ...publicOrderShape({ ...order, ecommerceOrder: order.ecommerceOrder ?? { paymentMethod, paymentStatus } }, { preorderMessage: preorderMessage ?? null }), currency, purchaseEventId };
}
