import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import {
  type EcommerceTrackingEventInput,

} from '@/features/ecommerce/schemas/ecommerce.schema';
import { buildTrackingPayload } from './event-tracking-payload';
import { readSettings, platformEnabled } from './event-tracking-settings';
type TrackingDeliveryContext = { siteId: string; site: { name: string } };

async function addEvent(context: TrackingDeliveryContext, input: EcommerceTrackingEventInput, orderId?: string | null) {
  const config = await prisma.ecommerceTrackingConfig.findUnique({ where: { siteId: context.siteId } });
  if (!config) return { accepted: false, disabled: true, duplicate: false };
  const settings = readSettings(config);
  if (!settings.toggles[input.event_name] || !platformEnabled(settings, input.platform)) return { accepted: false, disabled: true, duplicate: false };
  const payload = buildTrackingPayload(input, context.site.name, settings.mapping) as Prisma.InputJsonObject;
  try {
    await prisma.ecommerceTrackingEvent.create({
      data: { siteId: context.siteId, orderId: orderId ?? null, platform: input.platform, eventName: input.event_name, eventId: input.event_id, payload },
    });
    return { accepted: true, disabled: false, duplicate: false };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { accepted: true, disabled: false, duplicate: true };
    }
    throw error;
  }
}

export async function storeEcommerceTrackingEvent(context: EcommerceApiContext, input: EcommerceTrackingEventInput) {
  return addEvent(context, input);
}

export async function storeEcommerceTrackingEvents(context: EcommerceApiContext, events: EcommerceTrackingEventInput[]) {
  const results = [];
  for (const event of events) results.push(await addEvent(context, event));
  return { accepted: results.filter((result) => result.accepted).length, duplicates: results.filter((result) => result.duplicate).length, disabled: results.filter((result) => result.disabled).length };
}

export async function enqueueEcommercePurchaseEvent(context: TrackingDeliveryContext, orderId: string, eventId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, ecommerceOrder: { siteId: context.siteId } },
    select: {
      id: true, code: true, collectable: { select: { amount: true } }, customerPhone: true, customerAltPhone: true,
      ecommerceOrder: { select: { customerAccount: { select: { email: true } } } },
      lines: { select: { sku: true, quantity: true, unitPrice: true }, orderBy: { position: 'asc' } },
    },
  });
  if (!order) throw new NotFoundError('Ecommerce order');
  const shared = {
    event_name: 'Purchase' as const,
    event_id: eventId,
    event_time: Math.floor(Date.now() / 1000),
    currency: 'BDT' as const,
    value: Number(order.collectable?.amount ?? 0),
    customer: {
      ...(order.ecommerceOrder?.customerAccount?.email ? { email: order.ecommerceOrder.customerAccount.email } : {}),
      ...(order.customerPhone ? { phone: order.customerPhone } : order.customerAltPhone ? { phone: order.customerAltPhone } : {}),
    },
    order: {
      id: order.id,
      code: order.code,
      value: Number(order.collectable?.amount ?? 0),
      currency: 'BDT' as const,
      items: order.lines.map((line) => ({ sku: line.sku, quantity: line.quantity, price: Number(line.unitPrice) })),
    },
  };
  for (const platform of ['meta', 'google', 'tiktok'] as const) {
    await addEvent(context, { ...shared, platform }, order.id);
  }
}

export async function enqueueEcommercePurchaseEventForSite(siteId: string, orderId: string, eventId: string) {
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  await enqueueEcommercePurchaseEvent({ siteId, site }, orderId, eventId);
}
