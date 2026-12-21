import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { canonicalDistrict, isKnownDistrict } from '@/lib/geo/bd-locations';
import { dec } from '@/lib/money';
import type { StoreDeliveryQuote } from '@/features/store-delivery/shared';
import { findConfiguredOrderStore, isAggregateStockSufficient } from '@/features/ecommerce/domain/policies/store.policy';
import { priceOrder } from '@/features/orders/shared';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { EcommerceCartQuoteInput } from '@/features/ecommerce/schemas/ecommerce.schema';
import { getAggregatedAvailability, inventoryStores, productsForSiteWhere, requireSiteConfig } from './public-catalogue';
import { isDeliveryConfigurationError, storeDeliveryQuoteForSite } from './site-delivery';

export async function quoteEcommerceCart(context: EcommerceApiContext, input: EcommerceCartQuoteInput) {
  const config = requireSiteConfig(context);
  const items = await getPurchasableItems(prisma, context, input.items);
  const availability = await getAggregatedAvailability(prisma, context, items.map((item) => item.stockItemId));
  const stockSufficient = isAggregateStockSufficient(items, availability);
  const orderStoreConfigured = Boolean(findConfiguredOrderStore(config.orderStoreId, inventoryStores(context)));
  const linePricing = items.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice }));
  const subtotal = priceOrder({ lines: linePricing });
  const coupon = input.couponCode ? await resolveEcommerceCoupon(prisma, context, input.couponCode, subtotal.customerCollectable) : null;
  const discounted = priceOrder({ lines: linePricing, orderDiscountType: coupon?.discountType, orderDiscountValue: coupon?.discountValue });
  /*
   * Delivery is quoted by the connected store, exactly as checkout will charge
   * it. When that store cannot quote, the cart quote says so instead of
   * inventing a fallback: the final payable amount is genuinely unknown, so it
   * is reported as null and canPlaceOrder stays false.
   */
  let deliveryQuote: StoreDeliveryQuote | null = null;
  let deliveryError: { code: string; reason: string | null; message: string } | null = null;
  try {
    deliveryQuote = await storeDeliveryQuoteForSite(context, input.deliveryDistrict);
  } catch (error) {
    if (!isDeliveryConfigurationError(error)) throw error;
    deliveryError = {
      code: error.code,
      reason: typeof (error.details as { reason?: unknown } | undefined)?.reason === 'string'
        ? String((error.details as { reason?: unknown }).reason)
        : null,
      message: error.message,
    };
  }
  const finalTotals = deliveryQuote
    ? priceOrder({
      lines: linePricing,
      orderDiscountType: coupon?.discountType,
      orderDiscountValue: coupon?.discountValue,
      deliveryCharge: deliveryQuote.deliveryCharge,
    })
    : null;
  return {
    currency: config.currency,
    items: items.map((item) => ({
      stockItemId: item.stockItemId,
      title: item.title,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      available: availability.get(item.stockItemId) ?? 0,
      inStock: (availability.get(item.stockItemId) ?? 0) > 0,
    })),
    stockSufficient,
    orderStoreConfigured,
    /** Delivery charges belong to the connected store; clients never choose one. */
    deliveryChargeSource: 'STORE' as const,
    deliveryAvailable: Boolean(deliveryQuote),
    deliveryCharge: deliveryQuote?.deliveryCharge ?? null,
    deliveryRateSource: deliveryQuote?.source ?? null,
    deliveryError,
    canPlaceOrder: config.codEnabled && Boolean(deliveryQuote) && (config.allowLowStockOrders || stockSufficient),
    subtotal: subtotal.customerCollectable.toFixed(2),
    discount: discounted.orderDiscountAmount.toFixed(2),
    couponCode: coupon?.code ?? null,
    customerCollectable: finalTotals ? finalTotals.customerCollectable.toFixed(2) : null,
    codAvailable: config.codEnabled,
  };
}

export async function getEcommerceShippingQuote(context: EcommerceApiContext, input: { subtotal: string | number; district: string }) {
  const district = canonicalDistrict(input.district);
  if (!isKnownDistrict(district)) throw new ValidationError('Choose a valid Bangladesh district.');
  // The storefront's subtotal is accepted for compatibility but no longer
  // changes the amount: delivery is a store-owned district rate, with no
  // free-shipping threshold.
  const quote = await storeDeliveryQuoteForSite(context, district);
  return {
    district,
    currency: requireSiteConfig(context).currency,
    deliveryCharge: quote.deliveryCharge,
    rateSource: quote.source,
  };
}

export async function listPublicEcommerceCoupons(context: EcommerceApiContext) {
  const now = new Date();
  return prisma.ecommerceCoupon.findMany({
    where: { siteId: context.siteId, isActive: true, OR: [{ startsAt: null }, { startsAt: { lte: now } }], AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] },
    orderBy: { code: 'asc' },
    select: { code: true, discountType: true, discountValue: true, minSubtotal: true, expiresAt: true },
  }).then((coupons) => coupons.map((coupon) => ({ ...coupon, discountValue: String(coupon.discountValue), minSubtotal: String(coupon.minSubtotal), expiresAt: coupon.expiresAt?.toISOString() ?? null })));
}

export async function validatePublicEcommerceCoupon(context: EcommerceApiContext, input: { code: string; subtotal: string | number }) {
  const coupon = await resolveEcommerceCoupon(prisma, context, input.code, input.subtotal);
  const preview = priceOrder({ lines: [{ quantity: 1, unitPrice: input.subtotal }], orderDiscountType: coupon.discountType, orderDiscountValue: coupon.discountValue });
  return { valid: true, code: coupon.code, discountType: coupon.discountType, discountValue: coupon.discountValue, estimatedDiscount: preview.orderDiscountAmount.toFixed(2), currency: requireSiteConfig(context).currency };
}

export async function getPurchasableItems(tx: Pick<Tx, 'stockItem'>, context: EcommerceApiContext, input: Array<{ stockItemId: string; quantity: number }>) {
  const where: Prisma.StockItemWhereInput = {
    id: { in: input.map((item) => item.stockItemId) },
    isActive: true,
    product: productsForSiteWhere(context),
  };
  const items = await tx.stockItem.findMany({ where, select: { id: true, sku: true, sellingPrice: true, discountPrice: true, product: { select: { title: true } } } });
  if (items.length !== input.length) throw new ValidationError('One or more items are not published for this storefront.');
  return input.map((requested) => {
    const item = items.find((candidate) => candidate.id === requested.stockItemId)!;
    return { stockItemId: item.id, quantity: requested.quantity, unitPrice: String(item.discountPrice ?? item.sellingPrice), title: item.product.title };
  });
}

export async function resolveEcommerceCoupon(
  db: Pick<Tx, 'ecommerceCoupon'>,
  context: EcommerceApiContext,
  code: string,
  subtotal: Prisma.Decimal | string | number,
) {
  const normalizedCode = code.trim().toUpperCase();
  const coupon = await db.ecommerceCoupon.findFirst({
    where: { siteId: context.siteId, code: normalizedCode, isActive: true },
    select: { id: true, code: true, discountType: true, discountValue: true, minSubtotal: true, startsAt: true, expiresAt: true, maxUses: true, usageCount: true },
  });
  const now = new Date();
  if (!coupon || (coupon.startsAt && coupon.startsAt > now) || (coupon.expiresAt && coupon.expiresAt <= now) || (coupon.maxUses !== null && coupon.usageCount >= coupon.maxUses)) {
    throw new ValidationError('This coupon code is not valid for this storefront.');
  }
  if (dec(String(subtotal)).lessThan(coupon.minSubtotal)) throw new ValidationError('The cart subtotal does not meet this coupon’s minimum.');
  if (coupon.discountType !== 'FIXED' && coupon.discountType !== 'PERCENT') throw new ValidationError('This coupon is not configured correctly.');
  return { ...coupon, discountType: coupon.discountType as 'FIXED' | 'PERCENT', discountValue: String(coupon.discountValue) };
}
