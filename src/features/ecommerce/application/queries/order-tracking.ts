import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { normalizePhone } from '@/lib/validation/phone';
import { ApiRequestError } from '@/lib/api/http';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { enforceEcommerceRateLimit, ECOMMERCE_RATE_LIMITS } from '@/features/ecommerce/infrastructure/rate-limit';
import { customerOrderStatus, CUSTOMER_STATUS_LABELS, type CustomerOrderStatus } from '@/features/ecommerce/domain/policies/customer-status';
import { preorderMessageFor } from '../workflows/place-order';
import type { EcommerceCustomerIdentity } from '../commands/cart';

/**
 * Customer-facing order tracking (§4).
 *
 * BMS is the authoritative source of order and line statuses; this module is
 * the single translation surface customers see:
 *
 * - statuses (order + every line item) are mapped through customerOrderStatus
 *   (Pending→Order processing, Pre-order→Pre-order, Confirmed, Ready to
 *   dispatch→Preparing shipment, Dispatched→Shipped, Delivered, Return
 *   processing, Returned, Exchange processing, Exchanged, Cancelled …);
 * - the store-transfer case (internal On hold + "Store transfer requested")
 *   reads as normal processing — internal labels, staff notes, inventory
 *   buckets, financial figures and operational terminology NEVER appear here;
 * - product names, images, variants and quantities ARE shown — they are the
 *   customer's own order data;
 * - guest tracking requires the order code + the exact phone on the order
 *   within the authenticated site, is rate limited, and answers with the same
 *   404 for wrong code or wrong phone (no order enumeration).
 */

type TrackedOrder = {
  id: string;
  code: string;
  status: string;
  courierStatus: string;
  createdAt: Date;
  updatedAt: Date;
  ecommerceOrder: { paymentMethod: string; paymentStatus: string } | null;
  lines: Array<{
    id: string;
    productTitle: string;
    variantLabel: string | null;
    sku: string;
    imageUrl: string | null;
    quantity: number;
    status: string;
  }>;
  consignment: { provider: string; trackingCode: string | null; trackingUrl: string | null; status: string; submittedAt: Date } | null;
  statusHistory?: Array<{ fromStatus: string | null; toStatus: string; scope: string; createdAt: Date }>;
};

function trackedOrderShape(order: TrackedOrder, options: { includeEvents: boolean; preorderMessage: string | null }) {
  const status = customerOrderStatus(order.status);
  const lineStatuses = order.lines.map((line) => customerOrderStatus(line.status));
  return {
    id: order.id,
    code: order.code,
    status,
    statusLabel: CUSTOMER_STATUS_LABELS[status],
    // Courier delivery progress is customer-relevant; consignment internals
    // beyond provider/code/url/status are not.
    courierStatus: order.courierStatus,
    paymentMethod: order.ecommerceOrder?.paymentMethod ?? 'COD',
    paymentStatus: order.ecommerceOrder?.paymentStatus ?? 'UNPAID',
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    ...(status === 'PRE_ORDER' || lineStatuses.includes('PRE_ORDER')
      ? { preorderMessage: preorderMessageFor({ preorderMessage: options.preorderMessage }) }
      : {}),
    items: order.lines.map((line, index) => ({
      id: line.id,
      title: line.productTitle,
      variant: line.variantLabel,
      sku: line.sku,
      imageUrl: line.imageUrl,
      quantity: line.quantity,
      status: lineStatuses[index],
      statusLabel: CUSTOMER_STATUS_LABELS[lineStatuses[index]!],
    })),
    tracking: order.consignment ? {
      provider: order.consignment.provider,
      trackingCode: order.consignment.trackingCode,
      trackingUrl: order.consignment.trackingUrl,
      status: order.consignment.status,
      submittedAt: order.consignment.submittedAt.toISOString(),
    } : null,
    ...(options.includeEvents
      ? { timeline: customerTimeline(order) }
      : {}),
  };
}

/**
 * Customer-visible timeline: mapped status transitions only. Internal scopes
 * become customer wording, staff notes and internal statuses are collapsed —
 * repeated customer-facing statuses are deduplicated so internal On hold →
 * Pending hops never surface as distinct events.
 */
function customerTimeline(order: TrackedOrder) {
  const events = order.statusHistory ?? [];
  const timeline: Array<{ status: CustomerOrderStatus; label: string; scope: 'ORDER' | 'ITEM'; at: string }> = [];
  for (const event of events) {
    const status = customerOrderStatus(event.toStatus);
    const scope = event.scope === 'LINE' ? 'ITEM' as const : 'ORDER' as const;
    const previous = [...timeline].reverse().find((entry) => entry.scope === scope);
    if (previous && previous.status === status) continue;
    timeline.push({ status, label: CUSTOMER_STATUS_LABELS[status], scope, at: event.createdAt.toISOString() });
  }
  if (!timeline.length) {
    const status = customerOrderStatus(order.status);
    timeline.push({ status, label: CUSTOMER_STATUS_LABELS[status], scope: 'ORDER', at: order.createdAt.toISOString() });
  }
  return timeline;
}

const trackedSelect = {
  id: true,
  code: true,
  status: true,
  courierStatus: true,
  createdAt: true,
  updatedAt: true,
  ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } },
  lines: {
    orderBy: { position: 'asc' as const },
    select: { id: true, productTitle: true, variantLabel: true, sku: true, imageUrl: true, quantity: true, status: true },
  },
  consignment: { select: { provider: true, trackingCode: true, trackingUrl: true, status: true, submittedAt: true } },
};

export async function getEcommerceCustomerOrderTracking(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, ecommerceOrder: { siteId: context.siteId, customerAccountId: identity.accountId } },
    select: {
      ...trackedSelect,
      statusHistory: { orderBy: { createdAt: 'asc' }, select: { fromStatus: true, toStatus: true, scope: true, createdAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return trackedOrderShape(order, { includeEvents: true, preorderMessage: context.site.configuration?.preorderMessage ?? null });
}

export async function getEcommerceGuestOrderTracking(context: EcommerceApiContext, input: { code: string; phone: string }) {
  const code = input.code.trim().toUpperCase();
  const normalizedPhone = normalizePhone(input.phone) ?? input.phone.replace(/[\s()-]/g, '');
  // Strengthened guest tracking: rate limited per site + code/phone digest,
  // and the same generic 404 for a wrong code OR a wrong phone — probing
  // cannot distinguish existing from non-existing orders.
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.guestTracking, `${context.siteId}:${sha256(`${code}:${normalizedPhone}`).slice(0, 32)}`);
  const order = await prisma.order.findFirst({
    where: {
      code,
      customerPhone: normalizedPhone,
      ecommerceOrder: { siteId: context.siteId },
    },
    select: {
      ...trackedSelect,
      statusHistory: { orderBy: { createdAt: 'asc' }, select: { fromStatus: true, toStatus: true, scope: true, createdAt: true } },
    },
  });
  if (!order) throw new ApiRequestError(404, 'ORDER_NOT_FOUND', 'No order matches that order code and phone number.');
  return trackedOrderShape(order, { includeEvents: true, preorderMessage: context.site.configuration?.preorderMessage ?? null });
}
