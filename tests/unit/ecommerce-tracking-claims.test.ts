import { beforeEach, describe, expect, it, vi } from 'vitest';

type TestRecord = {
  id: string;
  sourceId: string;
  eventType: string;
  payload: unknown;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  createdAt: Date;
};

type EligibilityCondition = {
  status?: string | { in: string[] };
  nextAttemptAt?: { lte: Date };
  leaseExpiresAt?: { lte: Date };
};

type FindManyArgs = { where: { OR: EligibilityCondition[] }; take: number };
type UpdateManyArgs = {
  where: {
    id: string;
    attempts?: number;
    status?: string;
    leaseToken?: string | null;
    leaseExpiresAt?: { lte: Date };
    OR?: EligibilityCondition[];
  };
  data: {
    status: string;
    attempts?: { increment: number };
    leaseToken?: string | null;
    leaseExpiresAt?: Date | null;
    lastError?: string | null;
    nextAttemptAt?: Date;
    lastHttpStatus?: number | null;
    deliveredAt?: Date;
  };
};

const mocks = vi.hoisted(() => ({
  record: null as TestRecord | null,
  deliveries: 0,
  prisma: {
    ecommerceTrackingLog: {
      findMany: vi.fn(async (args: FindManyArgs) => {
        const record = mocks.record;
        if (!record || !isEligible(record, args.where.OR)) return [];
        return [{ ...record, site: { configuration: { trackingWebhookUrl: 'https://hooks.example.com/events', trackingWebhookSecret: null } } }].slice(0, args.take);
      }),
      updateMany: vi.fn(async (args: UpdateManyArgs) => {
        const record = mocks.record;
        if (!record || record.id !== args.where.id) return { count: 0 };
        if (args.data.status === 'PROCESSING') {
          if (record.attempts !== args.where.attempts || !args.where.OR || !isEligible(record, args.where.OR)) return { count: 0 };
          record.status = 'PROCESSING';
          record.attempts += args.data.attempts?.increment ?? 0;
          record.leaseToken = args.data.leaseToken ?? null;
          record.leaseExpiresAt = args.data.leaseExpiresAt ?? null;
          return { count: 1 };
        }
        if (args.data.status === 'FAILED' && args.where.status === 'PROCESSING') {
          const leaseLimit = args.where.leaseExpiresAt?.lte;
          if (record.status !== 'PROCESSING' || record.attempts !== args.where.attempts || !leaseLimit || !record.leaseExpiresAt || record.leaseExpiresAt > leaseLimit) return { count: 0 };
          Object.assign(record, args.data);
          return { count: 1 };
        }
        if (record.status !== 'PROCESSING' || record.leaseToken !== args.where.leaseToken) return { count: 0 };
        Object.assign(record, args.data);
        return { count: 1 };
      }),
    },
  },
}));

function isEligible(record: TestRecord, alternatives: EligibilityCondition[]): boolean {
  return alternatives.some((condition) => {
    if (condition.status && typeof condition.status === 'object' && condition.nextAttemptAt) {
      return condition.status.in.includes(record.status) && record.nextAttemptAt <= condition.nextAttemptAt.lte && record.attempts < 8;
    }
    const leaseLimit = condition.leaseExpiresAt?.lte;
    return condition.status === 'PROCESSING' && record.status === 'PROCESSING' &&
      leaseLimit !== undefined && record.leaseExpiresAt !== null && record.leaseExpiresAt <= leaseLimit;
  });
}

vi.mock('@/lib/db', () => ({ prisma: mocks.prisma }));
vi.mock('@/features/ecommerce/infrastructure/credentials', () => ({ decryptEcommerceSecret: (secret: string) => secret }));
vi.mock('@/features/ecommerce/infrastructure/webhook-security', () => ({
  resolveSafeEcommerceWebhookTarget: async (value: string) => ({ url: new URL(value), address: '8.8.8.8', family: 4 }),
  postEcommerceWebhook: async () => { mocks.deliveries += 1; return 204; },
}));

import { processEcommerceTrackingRetries } from '@/features/ecommerce/infrastructure/tracking';

function makeRecord(overrides: Partial<TestRecord> = {}): TestRecord {
  return {
    id: 'tracking-1',
    sourceId: 'event-1',
    eventType: 'ORDER_STATUS_CHANGED',
    payload: { eventId: 'event-1', event: 'ORDER_STATUS_CHANGED' },
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: new Date(0),
    leaseToken: null,
    leaseExpiresAt: null,
    createdAt: new Date(0),
    ...overrides,
  };
}

beforeEach(() => {
  mocks.record = makeRecord();
  mocks.deliveries = 0;
  mocks.prisma.ecommerceTrackingLog.findMany.mockClear();
  mocks.prisma.ecommerceTrackingLog.updateMany.mockClear();
});

describe('Ecommerce tracking outbox leases', () => {
  it('atomically allows only one overlapping cron run to deliver a pending event', async () => {
    const results = await Promise.all([
      processEcommerceTrackingRetries(10),
      processEcommerceTrackingRetries(10),
    ]);
    expect(mocks.deliveries).toBe(1);
    expect(mocks.record).toMatchObject({ status: 'DELIVERED', attempts: 1, leaseToken: null, leaseExpiresAt: null });
    expect(results.reduce((sum, result) => sum + result.delivered, 0)).toBe(1);
  });

  it('reclaims an expired lease and counts attempts from the persisted row', async () => {
    mocks.record = makeRecord({ status: 'PROCESSING', attempts: 2, leaseToken: 'expired-worker', leaseExpiresAt: new Date(0) });
    const result = await processEcommerceTrackingRetries(10);
    expect(result).toMatchObject({ examined: 1, delivered: 1 });
    expect(mocks.record).toMatchObject({ status: 'DELIVERED', attempts: 3, leaseToken: null });
  });

  it('marks an expired maximum-attempt lease failed instead of leaving it stuck', async () => {
    mocks.record = makeRecord({ status: 'PROCESSING', attempts: 8, leaseToken: 'expired-worker', leaseExpiresAt: new Date(0) });
    const result = await processEcommerceTrackingRetries(10);
    expect(result).toMatchObject({ examined: 1, failed: 1, delivered: 0 });
    expect(mocks.deliveries).toBe(0);
    expect(mocks.record).toMatchObject({ status: 'FAILED', attempts: 8, leaseToken: null, leaseExpiresAt: null });
  });
});
