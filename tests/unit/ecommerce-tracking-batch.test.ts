import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type Candidate = {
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
  createdAt: Date;
  updatedAt: Date;
  site: { name: string; trackingConfig: Record<string, unknown> };
};

const mocks = vi.hoisted(() => ({
  candidates: [] as Candidate[],
  prisma: {
    ecommerceTrackingEvent: {
      findMany: vi.fn(async () => mocks.candidates),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  },
  recordActivity: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => ({ prisma: mocks.prisma }));
vi.mock('@/lib/activity', () => ({ recordActivity: mocks.recordActivity }));

let processRetries: typeof import('@/features/ecommerce/application/event-tracking').processEcommerceTrackingEventRetries;
let encryptEcommerceSecret: typeof import('@/features/ecommerce/infrastructure/credentials').encryptEcommerceSecret;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalEncryptionKey = process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:5432/bms_unit_test';
  process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY = '4d70a2c9f85b3e61d4c02a78ef9b51364a7c0d2e5f9183b6a4c07d9e2f5b8163';
  ({ encryptEcommerceSecret } = await import('@/features/ecommerce/infrastructure/credentials'));
  ({ processEcommerceTrackingEventRetries: processRetries } = await import('@/features/ecommerce/application/event-tracking'));
});

afterAll(() => {
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (originalEncryptionKey === undefined) delete process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY;
  else process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY = originalEncryptionKey;
});

describe('Ecommerce provider retry batches', () => {
  it('delivers a bounded batch concurrently rather than serially', async () => {
    const config = {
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
    };
    const now = new Date();
    mocks.candidates = Array.from({ length: 12 }, (_, index) => ({
      id: `event-record-${index + 1}`,
      siteId: 'site-1',
      orderId: null,
      platform: 'meta',
      eventName: 'PageView',
      eventId: `browser-event-${index + 1}`,
      payload: { data: [{ event_name: 'PageView', event_id: `browser-event-${index + 1}` }] },
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: new Date(0),
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: null,
      lastHttpStatus: null,
      deliveredAt: null,
      createdAt: now,
      updatedAt: now,
      site: { name: 'Example shop', trackingConfig: config },
    }));
    mocks.prisma.ecommerceTrackingEvent.findMany.mockClear();
    mocks.prisma.ecommerceTrackingEvent.updateMany.mockClear();

    let active = 0;
    let maxActive = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return new Response('{}', { status: 200 });
    }));
    try {
      const result = await processRetries(40);
      expect(result).toEqual({ examined: 12, delivered: 12, retrying: 0, failed: 0 });
      expect(maxActive).toBeGreaterThan(1);
      expect(maxActive).toBeLessThanOrEqual(10);
      expect((globalThis.fetch as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(12);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
