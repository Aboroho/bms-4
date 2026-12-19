import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';

/** Recent courier events, for the settings screen's audit/review panel. */
export async function recentCourierEvents(take = 15) {
  return prisma.courierEvent.findMany({
    orderBy: { receivedAt: 'desc' },
    take,
    select: {
      id: true,
      provider: true,
      providerEventId: true,
      eventType: true,
      normalizedStatus: true,
      processingResult: true,
      processed: true,
      signatureValid: true,
      receivedAt: true,
      processedAt: true,
      orderId: true,
      payload: true,
      rawBodyHash: true,
      order: { select: { id: true, code: true } },
    },
  });
}

export type CourierWebhookReviewEvent = Awaited<ReturnType<typeof recentCourierEvents>>[number];

export async function getCourierWebhookEvent(eventId: string) {
  return prisma.courierEvent.findUnique({ where: { id: eventId } });
}

/** A staff-only view of retained webhook details for audit. */
export async function courierWebhookReviewPayload(eventId: string) {
  const event = await getCourierWebhookEvent(eventId);
  if (!event) throw new NotFoundError('Courier event');
  return {
    id: event.id,
    provider: event.provider,
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    normalizedStatus: event.normalizedStatus,
    signatureValid: event.signatureValid,
    processed: event.processed,
    processingResult: event.processingResult,
    receivedAt: event.receivedAt,
    rawBodyHash: event.rawBodyHash,
    payload: event.payload,
  };
}
