import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    processWebhooks: vi.fn(async (limit: number) => {
      calls.push(`webhooks:${limit}`);
      return { examined: limit, delivered: limit, retrying: 0, failed: 0 };
    }),
    processPlatformEvents: vi.fn(async (limit: number) => {
      calls.push(`platform:${limit}`);
      return { examined: limit, delivered: limit, retrying: 0, failed: 0 };
    }),
    pruneVisitorSessions: vi.fn(async () => 3),
  };
});

vi.mock('@/lib/api/http', () => ({
  apiFailure: (code: string, message: string, status: number) => Response.json({ ok: false, error: { code, message } }, { status }),
  apiSuccess: (data: unknown) => Response.json({ ok: true, data }),
}));
vi.mock('@/lib/api/cors', () => ({
  withApiCors: (handler: (request: Request) => Promise<Response>) => handler,
}));
vi.mock('@/features/ecommerce/infrastructure/tracking', () => ({ processEcommerceTrackingRetries: mocks.processWebhooks }));
vi.mock('@/features/ecommerce/application/event-tracking', () => ({ processEcommerceTrackingEventRetries: mocks.processPlatformEvents }));
vi.mock('@/features/ecommerce/application/queries/analytics', () => ({ pruneEcommerceVisitorSessions: mocks.pruneVisitorSessions }));

import { POST } from '@/app/api/ecommerce/v1/cron/tracking/route';

const cronSecret = 'ecommerce-cron-secret-with-at-least-32-bytes';

beforeEach(() => {
  vi.stubEnv('ECOMMERCE_CRON_SECRET', cronSecret);
  mocks.calls.length = 0;
  mocks.processWebhooks.mockClear();
  mocks.processPlatformEvents.mockClear();
  mocks.pruneVisitorSessions.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Ecommerce tracking retry cron', () => {
  it('shares a 40-record limit across both queues and runs the bounded queues sequentially', async () => {
    const response = await POST(new Request('https://bms.example/api/ecommerce/v1/cron/tracking', {
      method: 'POST',
      headers: { authorization: `Bearer ${cronSecret}` },
    }));
    const payload = await response.json() as { ok: boolean; data: { webhookEvents: { examined: number }; platformEvents: { examined: number }; expiredVisitorSessionsDeleted: number } };

    expect(response.status).toBe(200);
    expect(payload.ok).toBe(true);
    expect(payload.data.webhookEvents.examined + payload.data.platformEvents.examined).toBe(40);
    expect(mocks.calls).toEqual(['webhooks:20', 'platform:20']);
    expect(mocks.processWebhooks).toHaveBeenCalledWith(20);
    expect(mocks.processPlatformEvents).toHaveBeenCalledWith(20);
    expect(mocks.pruneVisitorSessions).toHaveBeenCalledWith(1000);
    expect(payload.data.expiredVisitorSessionsDeleted).toBe(3);
  });

  it('does not process either queue without a valid cron credential', async () => {
    const response = await POST(new Request('https://bms.example/api/ecommerce/v1/cron/tracking', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-secret' },
    }));

    expect(response.status).toBe(401);
    expect(mocks.processWebhooks).not.toHaveBeenCalled();
    expect(mocks.processPlatformEvents).not.toHaveBeenCalled();
  });
});
