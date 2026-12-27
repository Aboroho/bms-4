import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type TrackingRecord = {
  id: string;
  siteId: string;
  orderId: string | null;
  platform: string;
  eventName: string;
  eventId: string;
  payload: unknown;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  lastError: string | null;
  lastHttpStatus: number | null;
  deliveredAt: Date | null;
  site: { name: string; trackingConfig: Record<string, unknown> | null };
};

type UpdateArgs = {
  where: {
    id: string;
    status?: string;
    attempts?: number;
    leaseToken?: string | null;
    leaseExpiresAt?: { lte: Date };
    OR?: Array<Record<string, unknown>>;
  };
  data: Record<string, unknown>;
};

const mocks = vi.hoisted(() => ({
  record: null as TrackingRecord | null,
  prisma: {
    ecommerceTrackingEvent: {
      findMany: vi.fn(async (args: { where: { OR: Array<Record<string, unknown>> }; take: number }) => {
        const record = mocks.record;
        if (!record) return [];
        const due = args.where.OR.some((condition) => {
          const status = condition.status;
          const dueStatus = typeof status === 'object' && status !== null &&
            (status as { in?: string[] }).in?.includes(record.status) &&
            condition.nextAttemptAt !== undefined && record.attempts < 8;
          const nextAttemptAt = condition.nextAttemptAt as { lte?: Date } | undefined;
          if (dueStatus && nextAttemptAt?.lte && record.nextAttemptAt <= nextAttemptAt.lte) return true;
          const lease = condition.leaseExpiresAt as { lte?: Date } | undefined;
          return status === 'PROCESSING' && record.status === 'PROCESSING' &&
            Boolean(lease?.lte && record.leaseExpiresAt && record.leaseExpiresAt <= lease.lte);
        });
        return due ? [{ ...record, site: { ...record.site } }].slice(0, args.take) : [];
      }),
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async (args: UpdateArgs) => {
        const record = mocks.record;
        if (!record || record.id !== args.where.id) return { count: 0 };
        if (args.data.status === 'PROCESSING') {
          if (record.attempts !== args.where.attempts || !args.where.OR) return { count: 0 };
          const eligible = args.where.OR.some((condition) => {
            const status = condition.status;
            const next = condition.nextAttemptAt as { lte?: Date } | undefined;
            const lease = condition.leaseExpiresAt as { lte?: Date } | undefined;
            if (typeof status === 'object' && status !== null && (status as { in?: string[] }).in?.includes(record.status)) {
              return Boolean(next?.lte && record.nextAttemptAt <= next.lte && record.attempts < 8);
            }
            return status === 'PROCESSING' && record.status === 'PROCESSING' &&
              Boolean(lease?.lte && record.leaseExpiresAt && record.leaseExpiresAt <= lease.lte);
          });
          if (!eligible) return { count: 0 };
          record.status = 'PROCESSING';
          record.attempts += ((args.data.attempts as { increment: number } | undefined)?.increment ?? 0);
          record.leaseToken = (args.data.leaseToken as string | null | undefined) ?? null;
          record.leaseExpiresAt = (args.data.leaseExpiresAt as Date | null | undefined) ?? null;
          return { count: 1 };
        }
        if (args.data.status === 'FAILED' && args.where.status === 'PROCESSING') {
          const lease = args.where.leaseExpiresAt?.lte;
          if (record.status !== 'PROCESSING' || record.attempts !== args.where.attempts || !lease || !record.leaseExpiresAt || record.leaseExpiresAt > lease) return { count: 0 };
          Object.assign(record, args.data);
          return { count: 1 };
        }
        if (args.data.status === 'FAILED' && args.where.leaseExpiresAt) {
          const lease = args.where.leaseExpiresAt.lte;
          if (record.status !== 'PROCESSING' || record.attempts !== args.where.attempts || !record.leaseExpiresAt || record.leaseExpiresAt > lease) return { count: 0 };
          Object.assign(record, args.data);
          return { count: 1 };
        }
        if (args.where.status && record.status !== args.where.status) return { count: 0 };
        if (args.where.status && typeof args.where.status === 'object') {
          const statuses = (args.where.status as { in: string[] }).in;
          if (!statuses.includes(record.status)) return { count: 0 };
        }
        if (args.where.leaseToken !== undefined && record.leaseToken !== args.where.leaseToken) return { count: 0 };
        if (args.where.status === 'PROCESSING' && record.status !== 'PROCESSING') return { count: 0 };
        Object.assign(record, args.data);
        return { count: 1 };
      }),
    },
  },
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({ prisma: mocks.prisma }));
vi.mock('@/lib/activity', () => ({ recordActivity: mocks.recordActivity }));

let tracking: typeof import('@/features/ecommerce/application/event-tracking');
let sha256: typeof import('@/features/ecommerce/infrastructure/credentials').sha256;
let encryptEcommerceSecret: typeof import('@/features/ecommerce/infrastructure/credentials').encryptEcommerceSecret;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalEncryptionKey = process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:5432/bms_unit_test';
  process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY = '4d70a2c9f85b3e61d4c02a78ef9b51364a7c0d2e5f9183b6a4c07d9e2f5b8163';
  tracking = await import('@/features/ecommerce/application/event-tracking');
  ({ sha256, encryptEcommerceSecret } = await import('@/features/ecommerce/infrastructure/credentials'));
});

afterAll(() => {
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (originalEncryptionKey === undefined) delete process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY;
  else process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY = originalEncryptionKey;
});

function makeRecord(overrides: Partial<TrackingRecord> = {}): TrackingRecord {
  return {
    id: 'event-record-1',
    siteId: 'site-1',
    orderId: null,
    platform: 'meta',
    eventName: 'PageView',
    eventId: 'browser-event-1',
    payload: { data: [{ event_name: 'PageView', event_id: 'browser-event-1' }] },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: new Date(0),
    leaseToken: null,
    leaseExpiresAt: null,
    lastError: null,
    lastHttpStatus: null,
    deliveredAt: null,
    site: {
      name: 'Example shop',
      trackingConfig: {
        metaEnabled: true,
        metaPixelId: 'pixel-123',
        metaAccessTokenEncrypted: encryptEcommerceSecret('unit-meta-token'),
        googleEnabled: false,
        googleMeasurementId: null,
        googleApiSecretEncrypted: null,
        tiktokEnabled: false,
        tiktokPixelId: null,
        tiktokAccessTokenEncrypted: null,
        eventToggles: null,
        dataMapping: null,
      },
    },
    ...overrides,
  };
}

beforeEach(() => {
  mocks.record = makeRecord();
  mocks.recordActivity.mockClear();
  mocks.prisma.ecommerceTrackingEvent.findMany.mockClear();
  mocks.prisma.ecommerceTrackingEvent.findFirst.mockClear();
  mocks.prisma.ecommerceTrackingEvent.updateMany.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Ecommerce tracking mappings', () => {
  it('normalizes and SHA-256 hashes Meta and TikTok email and phone values', () => {
    const event = {
      platform: 'meta' as const,
      event_name: 'PageView' as const,
      event_id: 'browser-event-1',
      customer: { email: '  Customer@Example.Test ', phone: '+880 1700-000-000' },
    };
    const meta = tracking.buildTrackingPayload(event, 'Example shop') as { data: Array<{ user_data: { em: string[]; ph: string[] } }> };
    const emailHash = createHash('sha256').update('customer@example.test').digest('hex');
    const phoneHash = createHash('sha256').update('01700000000').digest('hex');
    expect(meta.data[0].user_data).toEqual({ em: [emailHash], ph: [phoneHash] });

    const tiktok = tracking.buildTrackingPayload({ ...event, platform: 'tiktok' }, 'Example shop') as { event: { user: { email: string; phone: string } } };
    expect(tiktok.event.user).toEqual({ email: emailHash, phone: phoneHash });
  });

  it('accepts the full supported browser event set and maps GA4 ecommerce names', () => {
    const event = { platform: 'google' as const, event_name: 'RemoveFromCart' as const, event_id: 'remove-cart-event', value: '1250.00', currency: 'BDT' as const };
    const payload = tracking.buildTrackingPayload(event, 'Example shop') as { events: Array<{ name: string; params: Record<string, unknown> }> };
    expect(payload.events[0]?.name).toBe('remove_from_cart');
    expect(payload.events[0]?.params).toMatchObject({ value: 1250, currency: 'BDT' });
  });

  it('keeps Meta mapped personal data hashed once and provider-required fields locked', () => {
    const mapping = {
      meta: {
        PageView: { 'user_data.em': { source: 'customer.email', transform: 'identity' } },
      },
    };
    const event = { platform: 'meta' as const, event_name: 'PageView' as const, event_id: 'event-1', customer: { email: 'Customer@Example.Test' } };
    const payload = tracking.buildTrackingPayload(event, 'Example shop', mapping) as { data: Array<{ user_data: { em: string[] } }> };
    expect(payload.data[0].user_data.em).toEqual([sha256('customer@example.test')]);
    expect(() => tracking.validateTrackingDataMapping({ meta: { PageView: { event_name: { source: 'event.event_name' } } } })).toThrow(/locked/i);
    expect(() => tracking.validateTrackingDataMapping({ meta: { PageView: { email: { source: 'customer.email', transform: 'sha256' } } } })).toThrow(/automatically normalized/i);
  });
});

describe('Ecommerce platform-event retry leases', () => {
  it('atomically delivers a single event when cron runs overlap', async () => {
    const results = await Promise.all([
      tracking.processEcommerceTrackingEventRetries(10),
      tracking.processEcommerceTrackingEventRetries(10),
    ]);
    expect((globalThis.fetch as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(mocks.record).toMatchObject({ status: 'DELIVERED', attempts: 1, leaseToken: null, leaseExpiresAt: null });
    expect(results.reduce((sum, result) => sum + result.delivered, 0)).toBe(1);
  });

  it('marks an expired maximum-attempt lease failed instead of leaving it stuck', async () => {
    mocks.record = makeRecord({ status: 'PROCESSING', attempts: 8, leaseToken: 'expired-worker', leaseExpiresAt: new Date(0) });
    const result = await tracking.processEcommerceTrackingEventRetries(10);
    expect(result).toMatchObject({ examined: 1, failed: 1, delivered: 0 });
    expect((globalThis.fetch as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect(mocks.record).toMatchObject({ status: 'FAILED', attempts: 8, leaseToken: null, leaseExpiresAt: null });
  });

  it('allows manual retry only for failed/retry events and claims the status transition atomically', async () => {
    const user = { id: 'admin', name: 'Admin', isSuperAdmin: true } as never;
    mocks.record = makeRecord({ status: 'PROCESSING', leaseToken: 'live-worker', leaseExpiresAt: new Date(Date.now() + 60_000) });
    mocks.prisma.ecommerceTrackingEvent.findFirst.mockResolvedValue({ id: 'event-record-1', platform: 'meta', eventName: 'PageView', eventId: 'browser-event-1', status: 'PROCESSING' } as never);
    await expect(tracking.retryEcommerceTrackingEvent(user, 'site-1', 'event-record-1')).rejects.toThrow(/only failed or retryable/i);
    expect(mocks.prisma.ecommerceTrackingEvent.updateMany).not.toHaveBeenCalled();

    mocks.record = makeRecord({ status: 'RETRY', attempts: 2 });
    mocks.prisma.ecommerceTrackingEvent.findFirst.mockResolvedValue({ id: 'event-record-1', platform: 'meta', eventName: 'PageView', eventId: 'browser-event-1', status: 'RETRY' } as never);
    mocks.prisma.ecommerceTrackingEvent.updateMany.mockImplementationOnce(async () => {
      const record = mocks.record!;
      record.status = 'PENDING'; record.attempts = 0; record.leaseToken = null; record.leaseExpiresAt = null;
      return { count: 1 };
    });
    await expect(tracking.retryEcommerceTrackingEvent(user, 'site-1', 'event-record-1')).resolves.toMatchObject({ queued: true });
    expect(mocks.prisma.ecommerceTrackingEvent.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'event-record-1', siteId: 'site-1', status: { in: ['FAILED', 'RETRY'] } } }));
    expect(mocks.recordActivity).toHaveBeenCalledOnce();
  });
});

describe('Ecommerce provider response parsing (delivery honesty)', () => {
  function stubFetch(response: () => Response | Promise<Response>) {
    vi.stubGlobal('fetch', vi.fn(async () => response()));
  }

  it('treats a Meta Graph error object on HTTP 200 as rejection, preserving code/message/fbtrace_id', async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ error: { message: 'Invalid OAuth access token', code: 190, type: 'OAuthException', fbtrace_id: 'trace-1' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const result = await tracking.processEcommerceTrackingEventRetries(10);
    expect(result).toMatchObject({ delivered: 0, retrying: 1 });
    expect(mocks.record).toMatchObject({ status: 'RETRY', lastHttpStatus: 200 });
    expect(mocks.record?.lastError).toContain('code=190');
    expect(mocks.record?.lastError).toContain('Invalid OAuth access token');
    expect(mocks.record?.lastError).toContain('fbtrace_id=trace-1');
  });

  it('treats Meta events_received=0 as not delivered even on HTTP 200', async () => {
    stubFetch(() => new Response(JSON.stringify({ events_received: 0, fbtrace_id: 'trace-2' }), { status: 200 }));
    await tracking.processEcommerceTrackingEventRetries(10);
    expect(mocks.record).toMatchObject({ status: 'RETRY' });
    expect(mocks.record?.lastError).toContain('0 events received');
  });

  it('distinguishes a transport failure (no HTTP status) from a provider rejection', async () => {
    stubFetch(() => {
      throw new Error('socket hang up');
    });
    await tracking.processEcommerceTrackingEventRetries(10);
    expect(mocks.record).toMatchObject({ status: 'RETRY', lastHttpStatus: null });
    expect(mocks.record?.lastError).toContain('failed or timed out');
  });

  function tiktokRecord() {
    return makeRecord({
      platform: 'tiktok',
      payload: { event: { event: 'Purchase', event_time: 1_700_000_000, event_id: 'evt-tt-1', properties: { value: 10, currency: 'BDT' } } },
      site: {
        name: 'Example shop',
        trackingConfig: {
          metaEnabled: false,
          metaPixelId: null,
          metaAccessTokenEncrypted: null,
          googleEnabled: false,
          googleMeasurementId: null,
          googleApiSecretEncrypted: null,
          tiktokEnabled: true,
          tiktokPixelId: 'pixel-tt',
          tiktokAccessTokenEncrypted: encryptEcommerceSecret('unit-tiktok-token'),
          eventToggles: null,
          dataMapping: null,
        },
      },
    });
  }

  it('sends the TikTok Events API 2.0 body and requires body code 0', async () => {
    let sentBody: Record<string, unknown> | null = null;
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ code: 0, message: 'OK', request_id: 'req-1' }), { status: 200 });
    }));
    mocks.record = tiktokRecord();
    await tracking.processEcommerceTrackingEventRetries(10);
    expect(mocks.record).toMatchObject({ status: 'DELIVERED' });
    expect(sentBody).toMatchObject({ event_source: 'web', event_source_id: 'pixel-tt' });
    expect(sentBody).not.toHaveProperty('pixel_code');
    expect(Array.isArray((sentBody as unknown as { data?: unknown }).data)).toBe(true);
  });

  it('treats a TikTok non-zero body code on HTTP 200 as rejection', async () => {
    stubFetch(() => new Response(JSON.stringify({ code: 40001, message: 'Invalid pixel code', request_id: 'req-2' }), { status: 200 }));
    mocks.record = tiktokRecord();
    await tracking.processEcommerceTrackingEventRetries(10);
    expect(mocks.record).toMatchObject({ status: 'RETRY' });
    expect(mocks.record?.lastError).toContain('code=40001');
    expect(mocks.record?.lastError).toContain('Invalid pixel code');
  });
});
