import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';

/**
 * Courier events for read-only consumers (the internal API's settings view and
 * retry lookups).
 *
 * Provider payloads and request bodies are deliberately not selected here: raw
 * webhook material is served only through the dedicated raw-data permission.
 */

/** Recent authenticated courier events, newest first (summary fields only). */
export async function recentCourierEvents(take = 15) {
  return prisma.courierEvent.findMany({
    orderBy: { receivedAt: 'desc' },
    take,
    select: {
      id: true,
      provider: true,
      providerEventId: true,
      eventType: true,
      rawStatus: true,
      normalizedStatus: true,
      consignmentId: true,
      invoice: true,
      providerOccurredAt: true,
      processingResult: true,
      processed: true,
      signatureValid: true,
      receivedAt: true,
      processedAt: true,
      orderId: true,
      order: { select: { id: true, code: true } },
    },
  });
}

export type CourierWebhookReviewEvent = Awaited<ReturnType<typeof recentCourierEvents>>[number];

/** The stored logical event, including its adapter-redacted payload, for retry. */
export async function getCourierWebhookEvent(eventId: string) {
  return prisma.courierEvent.findUnique({ where: { id: eventId } });
}

/**
 * Stored event plus a count of the HTTP attempts that carried it. Used by the
 * settings detail view once the raw-data permission has been checked by the
 * caller.
 */
export async function courierWebhookReviewPayload(eventId: string) {
  const event = await getCourierWebhookEvent(eventId);
  if (!event) throw new NotFoundError('Courier event');
  return {
    id: event.id,
    provider: event.provider,
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    normalizedStatus: event.normalizedStatus,
    rawStatus: event.rawStatus,
    signatureValid: event.signatureValid,
    processed: event.processed,
    processingResult: event.processingResult,
    receivedAt: event.receivedAt,
    rawBodyHash: event.rawBodyHash,
    payload: event.payload,
  };
}
