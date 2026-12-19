import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { normalizePhone } from '@/lib/validation/phone';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { EcommerceCustomerIdentity } from '../commands/cart';
import { publicOrderStatus } from '../workflows/place-order';

export async function getEcommerceCustomerOrderTracking(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, ecommerceOrder: { siteId: context.siteId, customerAccountId: identity.accountId } },
    select: {
      id: true,
      code: true,
      status: true,
      courierStatus: true,
      createdAt: true,
      updatedAt: true,
      consignment: { select: { provider: true, trackingCode: true, trackingUrl: true, status: true, submittedAt: true } },
      statusHistory: { orderBy: { createdAt: 'asc' }, select: { fromStatus: true, toStatus: true, scope: true, createdAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return {
    id: order.id,
    code: order.code,
    status: publicOrderStatus(order.status),
    courierStatus: order.courierStatus,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    tracking: order.consignment ? {
      provider: order.consignment.provider,
      trackingCode: order.consignment.trackingCode,
      trackingUrl: order.consignment.trackingUrl,
      status: order.consignment.status,
      submittedAt: order.consignment.submittedAt.toISOString(),
    } : null,
    events: order.statusHistory.map((event) => ({ from: event.fromStatus ? publicOrderStatus(event.fromStatus) : null, to: publicOrderStatus(event.toStatus), scope: event.scope, at: event.createdAt.toISOString() })),
  };
}

export async function getEcommerceGuestOrderTracking(context: EcommerceApiContext, input: { code: string; phone: string }) {
  const normalizedPhone = normalizePhone(input.phone) ?? input.phone.replace(/[\s()-]/g, '');
  const order = await prisma.order.findFirst({
    where: {
      code: input.code,
      customerPhone: normalizedPhone,
      ecommerceOrder: { siteId: context.siteId },
    },
    select: {
      id: true, code: true, status: true, courierStatus: true, createdAt: true, updatedAt: true,
      consignment: { select: { provider: true, trackingCode: true, trackingUrl: true, status: true, submittedAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return {
    id: order.id,
    code: order.code,
    status: publicOrderStatus(order.status),
    courierStatus: order.courierStatus,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    tracking: order.consignment ? {
      provider: order.consignment.provider,
      trackingCode: order.consignment.trackingCode,
      trackingUrl: order.consignment.trackingUrl,
      status: order.consignment.status,
      submittedAt: order.consignment.submittedAt.toISOString(),
    } : null,
  };
}
