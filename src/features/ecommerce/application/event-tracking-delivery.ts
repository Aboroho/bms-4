import 'server-only';

import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { decryptEcommerceSecret } from '@/features/ecommerce/infrastructure/credentials';
import {
  type EcommerceTrackingEventInput,

} from '@/features/ecommerce/schemas/ecommerce.schema';

import { TrackingPlatform, TrackingEventName, MAX_ATTEMPTS, MAX_CONCURRENT_DELIVERIES, RETRY_DELAYS_MS, LEASE_MS } from './event-tracking-config';
import { buildTrackingPayload } from './event-tracking-payload';
import { readSettings, platformEnabled, parsePayload } from './event-tracking-settings';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
async function sendToProvider(platform: TrackingPlatform, payload: Record<string, unknown>, config: {
  metaPixelId: string | null; metaAccessTokenEncrypted: string | null; googleMeasurementId: string | null; googleApiSecretEncrypted: string | null;
  tiktokPixelId: string | null; tiktokAccessTokenEncrypted: string | null;
}, testCode?: string): Promise<{ success: boolean; httpStatus: number | null; error: string | null }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    let url: URL;
    const headers = new Headers({ 'content-type': 'application/json' });
    let body: unknown = payload;
    if (platform === 'meta') {
      if (!config.metaPixelId || !config.metaAccessTokenEncrypted) return { success: false, httpStatus: null, error: 'Meta credentials are incomplete.' };
      const token = decryptEcommerceSecret(config.metaAccessTokenEncrypted);
      url = new URL(`https://graph.facebook.com/v20.0/${encodeURIComponent(config.metaPixelId)}/events`);
      url.searchParams.set('access_token', token);
      if (testCode) payload.test_event_code = testCode;
    } else if (platform === 'google') {
      if (!config.googleMeasurementId || !config.googleApiSecretEncrypted) return { success: false, httpStatus: null, error: 'Google credentials are incomplete.' };
      url = new URL('https://www.google-analytics.com/mp/collect');
      url.searchParams.set('measurement_id', config.googleMeasurementId);
      url.searchParams.set('api_secret', decryptEcommerceSecret(config.googleApiSecretEncrypted));
      if (testCode) {
        const events = Array.isArray(payload.events) ? payload.events as Array<Record<string, unknown>> : [];
        for (const event of events) event.params = { ...(event.params as object ?? {}), debug_mode: true, debug_test_code: testCode };
      }
    } else {
      if (!config.tiktokPixelId || !config.tiktokAccessTokenEncrypted) return { success: false, httpStatus: null, error: 'TikTok credentials are incomplete.' };
      url = new URL('https://business-api.tiktok.com/open_api/v1.3/event/track/');
      headers.set('Access-Token', decryptEcommerceSecret(config.tiktokAccessTokenEncrypted));
      body = { pixel_code: config.tiktokPixelId, event: payload.event, ...(testCode ? { test_event: true, test_code: testCode } : {}) };
    }
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, cache: 'no-store' });
    if (response.ok) return { success: true, httpStatus: response.status, error: null };
    return { success: false, httpStatus: response.status, error: `Provider returned HTTP ${response.status}.` };
  } catch {
    return { success: false, httpStatus: null, error: 'Provider delivery failed or timed out.' };
  } finally {
    clearTimeout(timeout);
  }
}

export async function testEcommerceTrackingProvider(user: SessionUser, input: { siteId: string; platform: TrackingPlatform; eventName: TrackingEventName; testCode: string }) {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.manage')) throw new ForbiddenError('You do not have permission to test Ecommerce tracking.');
  const config = await prisma.ecommerceTrackingConfig.findUnique({ where: { siteId: input.siteId } });
  if (!config) throw new NotFoundError('Tracking configuration');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: input.siteId }, select: { name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const event: EcommerceTrackingEventInput = {
    platform: input.platform, event_name: input.eventName, event_id: `test_${randomUUID()}`,
    page_url: 'https://store.example.test/', value: 1234, currency: 'BDT',
    customer: { email: 'test@example.test', phone: '+8801700000000' },
    order: { id: `test-order-${randomUUID()}`, code: 'TEST-ORDER', value: 1234, currency: 'BDT', items: [{ sku: 'TEST-SKU', quantity: 1, price: 1234 }] },
  };
  const settings = readSettings(config);
  if (!platformEnabled(settings, input.platform)) throw new ValidationError('Enable this platform and configure its credentials before testing.');
  const payload = buildTrackingPayload(event, site.name, settings.mapping);
  const result = await sendToProvider(input.platform, payload, config, input.testCode.trim());
  return { ...result, test: true, eventId: event.event_id };
}

export async function listEcommerceTrackingEventLogs(user: SessionUser, siteId: string) {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.tracking.view')) throw new ForbiddenError('You do not have permission to view Ecommerce tracking events.');
  const events = await prisma.ecommerceTrackingEvent.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: 100,
    select: { id: true, platform: true, eventName: true, eventId: true, status: true, attempts: true, nextAttemptAt: true, lastHttpStatus: true, lastError: true, deliveredAt: true, createdAt: true },
  });
  return events.map((event) => ({ ...event, nextAttemptAt: event.nextAttemptAt.toISOString(), deliveredAt: event.deliveredAt?.toISOString() ?? null, createdAt: event.createdAt.toISOString() }));
}

export async function retryEcommerceTrackingEvent(user: SessionUser, siteId: string, eventId: string) {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.tracking.retry')) throw new ForbiddenError('You do not have permission to retry Ecommerce tracking events.');
  const event = await prisma.ecommerceTrackingEvent.findFirst({ where: { id: eventId, siteId }, select: { id: true, platform: true, eventName: true, eventId: true, status: true } });
  if (!event) throw new NotFoundError('Tracking event');
  if (!['FAILED', 'RETRY'].includes(event.status)) throw new ConflictError('Only failed or retryable tracking events can be manually retried.');
  const queued = await prisma.ecommerceTrackingEvent.updateMany({
    where: { id: eventId, siteId, status: { in: ['FAILED', 'RETRY'] } },
    data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), leaseToken: null, leaseExpiresAt: null, lastError: null, lastHttpStatus: null, deliveredAt: null },
  });
  if (queued.count !== 1) throw new ConflictError('This tracking event changed state before it could be retried.');
  await recordActivity(prisma, user, { module: 'ecommerce', action: 'TRACKING_EVENT_RETRY', entityType: 'EcommerceTrackingEvent', entityId: eventId, afterData: { platform: event.platform, eventName: event.eventName, eventId: event.eventId } });
  return { siteId, eventId, queued: true };
}

type RetryRecord = Awaited<ReturnType<typeof listRetryRecords>>[number];
async function listRetryRecords(now: Date, limit: number) {
  return prisma.ecommerceTrackingEvent.findMany({
    where: { OR: [
      { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } },
      { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
    ] },
    orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }], take: Math.max(1, Math.min(limit, 100)),
    include: { site: { select: { name: true, trackingConfig: true } } },
  });
}

async function processRetryRecord(record: RetryRecord, now: Date): Promise<'delivered' | 'retrying' | 'failed' | 'skipped'> {
  if (record.attempts >= MAX_ATTEMPTS) {
    if (record.status !== 'PROCESSING') return 'skipped';
    const exhausted = await prisma.ecommerceTrackingEvent.updateMany({
      where: { id: record.id, status: 'PROCESSING', attempts: record.attempts, leaseExpiresAt: { lte: now } },
      data: { status: 'FAILED', leaseToken: null, leaseExpiresAt: null, lastError: record.lastError ?? 'Maximum provider delivery attempts were exhausted.' },
    });
    return exhausted.count === 1 ? 'failed' : 'skipped';
  }
  const leaseToken = randomUUID();
  const claim = await prisma.ecommerceTrackingEvent.updateMany({
    where: { id: record.id, attempts: record.attempts, OR: [
      { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: now } },
      { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
    ] },
    data: { status: 'PROCESSING', attempts: { increment: 1 }, leaseToken, leaseExpiresAt: new Date(now.getTime() + LEASE_MS) },
  });
  if (claim.count !== 1) return 'skipped';
  const config = record.site.trackingConfig;
  const platform = record.platform as TrackingPlatform;
  const result = config ? await sendToProvider(platform, parsePayload(record.payload), config) : { success: false, httpStatus: null, error: 'Tracking configuration was removed.' };
  const attempt = record.attempts + 1;
  const terminal = result.success || attempt >= MAX_ATTEMPTS;
  const status = result.success ? 'DELIVERED' : terminal ? 'FAILED' : 'RETRY';
  const delay = RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)] ?? 6 * 60 * 60_000;
  const completed = await prisma.ecommerceTrackingEvent.updateMany({
    where: { id: record.id, status: 'PROCESSING', leaseToken },
    data: { status, lastHttpStatus: result.httpStatus, lastError: result.error, nextAttemptAt: result.success ? now : new Date(now.getTime() + delay), leaseToken: null, leaseExpiresAt: null, ...(result.success ? { deliveredAt: new Date() } : {}) },
  });
  if (completed.count !== 1) return 'skipped';
  if (result.success) return 'delivered';
  return terminal ? 'failed' : 'retrying';
}

export async function processEcommerceTrackingEventRetries(limit = 50) {
  const candidates = await listRetryRecords(new Date(), limit);
  const summary = { examined: 0, delivered: 0, retrying: 0, failed: 0 };
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const record = candidates[cursor];
      cursor += 1;
      if (!record) return;
      const result = await processRetryRecord(record, new Date());
      if (result === 'skipped') continue;
      summary.examined += 1;
      if (result === 'delivered') summary.delivered += 1;
      else if (result === 'retrying') summary.retrying += 1;
      else summary.failed += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_DELIVERIES, candidates.length) }, () => worker()));
  return summary;
}
