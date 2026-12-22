import 'server-only';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { decryptEcommerceSecret } from '@/features/ecommerce/infrastructure/credentials';
import { postEcommerceWebhook, resolveSafeEcommerceWebhookTarget } from '@/features/ecommerce/infrastructure/webhook-security';
import { can } from '@/lib/auth/authorize';

const MAX_ATTEMPTS = 8;
const LEASE_DURATION_MS = 2 * 60_000;
const MAX_CONCURRENT_DELIVERIES = 10;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

/**
 * Adds a sanitized, transactional outbox record for a storefront order event.
 * Callers invoke this only after the existing order service has applied its
 * transition; no stock, status, or courier policy is implemented here.
 */
export async function enqueueEcommerceTrackingEvent(tx: Tx, orderId: string, eventType: string): Promise<void> {
  const ecommerceOrder = await tx.ecommerceOrder.findUnique({
    where: { orderId },
    select: {
      siteId: true,
      site: { select: { configuration: { select: { trackingWebhookUrl: true } } } },
    },
  });
  if (!ecommerceOrder?.site.configuration?.trackingWebhookUrl) return;

  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      status: true,
      courierStatus: true,
      consignment: { select: { provider: true, trackingCode: true } },
    },
  });
  if (!order) return;

  const sourceId = randomUUID();
  const payload: Prisma.InputJsonObject = {
    eventId: sourceId,
    event: eventType,
    occurredAt: new Date().toISOString(),
    order: {
      id: order.id,
      code: order.code,
      status: order.status,
      courierStatus: order.courierStatus,
      ...(order.consignment ? {
        tracking: {
          provider: order.consignment.provider,
          trackingCode: order.consignment.trackingCode,
        },
      } : {}),
    },
  };
  await tx.ecommerceTrackingLog.create({
    data: {
      siteId: ecommerceOrder.siteId,
      orderId,
      sourceId,
      eventType: eventType.slice(0, 60),
      payload,
    },
  });
}

type RetryCandidate = Awaited<ReturnType<typeof listRetryCandidates>>[number];

async function listRetryCandidates(now: Date, limit: number) {
  return prisma.ecommerceTrackingLog.findMany({
    where: {
      OR: [
        { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } },
        { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
      ],
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
    take: Math.max(1, Math.min(limit, 100)),
    include: {
      site: { select: { configuration: { select: { trackingWebhookUrl: true, trackingWebhookSecret: true } } } },
    },
  });
}

/** Atomic compare-and-set claim. Competing cron invocations can observe the
 * same candidate, but only one can move it into a live PROCESSING lease. */
async function claimRetryCandidate(record: RetryCandidate, now: Date): Promise<{ token: string; attempt: number } | { exhausted: true } | null> {
  if (record.attempts >= MAX_ATTEMPTS) {
    if (record.status !== 'PROCESSING') return null;
    const terminalize = await prisma.ecommerceTrackingLog.updateMany({
      where: { id: record.id, status: 'PROCESSING', attempts: record.attempts, leaseExpiresAt: { lte: now } },
      data: {
        status: 'FAILED',
        lastError: 'Delivery lease expired after the maximum attempts; queue a manual retry.',
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    return terminalize.count === 1 ? { exhausted: true } : null;
  }

  const token = randomUUID();
  const claim = await prisma.ecommerceTrackingLog.updateMany({
    where: {
      id: record.id,
      attempts: record.attempts,
      OR: [
        { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: now } },
        { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
      ],
    },
    data: {
      status: 'PROCESSING',
      attempts: { increment: 1 },
      leaseToken: token,
      leaseExpiresAt: new Date(now.getTime() + LEASE_DURATION_MS),
    },
  });
  return claim.count === 1 ? { token, attempt: record.attempts + 1 } : null;
}

async function deliver(record: RetryCandidate): Promise<{ success: boolean; httpStatus: number | null; error: string | null }> {
  const webhookUrl = record.site.configuration?.trackingWebhookUrl;
  if (!webhookUrl) return { success: false, httpStatus: null, error: 'Tracking endpoint is not configured.' };

  try {
    const target = await resolveSafeEcommerceWebhookTarget(webhookUrl);
    const encryptedSecret = record.site.configuration?.trackingWebhookSecret;
    const secret = encryptedSecret ? decryptEcommerceSecret(encryptedSecret) : null;
    const body = JSON.stringify(record.payload);
    const httpStatus = await postEcommerceWebhook(target, body, secret);
    if (httpStatus >= 200 && httpStatus < 300) return { success: true, httpStatus, error: null };
    return { success: false, httpStatus, error: `Endpoint returned HTTP ${httpStatus}.` };
  } catch {
    return { success: false, httpStatus: null, error: 'Delivery failed due to an unavailable or unsafe endpoint.' };
  }
}

async function processCandidate(candidate: RetryCandidate): Promise<'delivered' | 'retrying' | 'failed' | 'skipped'> {
  const startedAt = new Date();
  const claim = await claimRetryCandidate(candidate, startedAt);
  if (!claim) return 'skipped';
  if ('exhausted' in claim) return 'failed';

  const result = await deliver(candidate);
  const terminal = result.success || claim.attempt >= MAX_ATTEMPTS;
  const nextAttemptAt = result.success
    ? startedAt
    : new Date(startedAt.getTime() + (RETRY_DELAYS_MS[Math.min(claim.attempt - 1, RETRY_DELAYS_MS.length - 1)] ?? 6 * 60 * 60_000));
  const status = result.success ? 'DELIVERED' : terminal ? 'FAILED' : 'RETRY';
  const completed = await prisma.ecommerceTrackingLog.updateMany({
    where: { id: candidate.id, status: 'PROCESSING', leaseToken: claim.token },
    data: {
      status,
      nextAttemptAt,
      lastHttpStatus: result.httpStatus,
      lastError: result.error,
      leaseToken: null,
      leaseExpiresAt: null,
      ...(result.success ? { deliveredAt: new Date() } : {}),
    },
  });
  if (completed.count !== 1) return 'skipped';
  if (result.success) return 'delivered';
  return terminal ? 'failed' : 'retrying';
}

/** Called only by the authenticated cron endpoint; no process survives the request. */
export async function processEcommerceTrackingRetries(limit = 50): Promise<{ examined: number; delivered: number; retrying: number; failed: number }> {
  const candidates = await listRetryCandidates(new Date(), limit);
  const result = { examined: 0, delivered: 0, retrying: 0, failed: 0 };
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      const candidate = candidates[index];
      if (!candidate) return;
      const outcome = await processCandidate(candidate);
      if (outcome !== 'skipped') result.examined += 1;
      if (outcome === 'delivered') result.delivered += 1;
      else if (outcome === 'retrying') result.retrying += 1;
      else if (outcome === 'failed') result.failed += 1;
    }
  };

  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_DELIVERIES, candidates.length) }, () => worker()));
  return result;
}
