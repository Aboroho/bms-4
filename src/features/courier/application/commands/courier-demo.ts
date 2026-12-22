import 'server-only';
import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { assertOrderNotCancelledExchange } from '@/features/orders/shared';
import { type CourierProviderStatus } from '@/integrations/courier/types';
import { demoTrackingAt, demoWebhookPayload, demoWebhookSignature, isCourierDemoAllowed } from '@/integrations/courier/demo';

import { processCourierWebhook } from '../workflows/courier-webhooks';
import { requireCourierPermission } from './book-consignment';
import { hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Development-only helper for the simulator screen: advances the scripted journey
 * to the elapsed point and posts the resulting event through the same webhook
 * processor, so the demo exercises the real path end to end.
 */
export async function simulateDemoCourierTick(user: SessionUser, orderId: string): Promise<{ status: CourierProviderStatus; applied: string | null }> {
  requireCourierPermission(user);
  if (!isCourierDemoAllowed()) throw new DomainError('The demo courier only runs in development builds.', 'DEMO_FORBIDDEN');
  const consignment = await prisma.courierConsignment.findFirst({
    where: { orderId, provider: 'demo' },
    select: { consignmentId: true, trackingCode: true, submittedAt: true, orderId: true, order: { select: { storeId: true, status: true, isExchange: true } } },
  });
  if (!consignment?.trackingCode) throw new DomainError('This order has no demo consignment.', 'NO_CONSIGNMENT');
  if (!hasStoreAccess(user, consignment.order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(consignment.order);
  const snapshot = demoTrackingAt(consignment.trackingCode, consignment.submittedAt.toISOString());

  // Replay every reached stop in order, the way a courier would deliver them, so
  // the intermediate (in transit) step is applied too. Event ids carry the event
  // time, so re-running the simulator only adds the stops that are genuinely new.
  const stops = snapshot.events.filter(
    (event, index, all) => all.findIndex((candidate) => candidate.status === event.status) === index && event.status !== 'booked',
  );
  let applied: string | null = 'The demo parcel has not moved yet — its route has no event beyond booking.';
  for (const stop of stops) {
    const payload = demoWebhookPayload(consignment.trackingCode, stop.status, stop.note, stop.at, consignment.consignmentId);
    const outcome = await processCourierWebhook({
      provider: 'demo',
      rawBody: JSON.stringify(payload),
      headers: new Headers({ 'x-demo-signature': demoWebhookSignature(JSON.stringify(payload)) }),
      payload,
    });
    if (!outcome.accepted) throw new DomainError(outcome.reason ?? 'The demo webhook was rejected.', 'DEMO_WEBHOOK_FAILED');
    applied = outcome.duplicate ? `${stop.status} was already delivered to this order.` : (outcome.reason ?? applied);
  }
  return { status: snapshot.status, applied };
}

/** Pending simulators: demo consignments that have not finished their journey. */
export async function demoParcelsAwaitingEvent(take = 10) {
  if (!isCourierDemoAllowed()) return [];
  return prisma.courierConsignment.findMany({
    where: { provider: 'demo', cancelledAt: null, status: { in: ['booked', 'in_transit'] } },
    orderBy: { submittedAt: 'asc' },
    take,
    select: { orderId: true, trackingCode: true, submittedAt: true, status: true, order: { select: { code: true, courierStatus: true } } },
  });
}

/** Exposed for tests: the demo journey outcome for a code. */
export function demoOutcomeFor(trackingCode: string, bookedAt: string) {
  return demoTrackingAt(trackingCode, bookedAt);
}
