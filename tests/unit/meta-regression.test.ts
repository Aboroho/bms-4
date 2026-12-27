import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMetaGraphClient, PAGE_WEBHOOK_FIELDS } from '@/features/communications/infrastructure/meta-graph';
import { metaAppConfig } from '@/features/communications/infrastructure/meta-config';
import { metaGraphApiVersion } from '@/lib/meta-graph-version';
import { buildTrackingPayload } from '@/features/ecommerce/application/event-tracking-payload';
import {
  DEFAULT_TRACKING_MAPPING,
  TRACKING_EVENT_NAMES,
  validateTrackingDataMapping,
} from '@/features/ecommerce/application/event-tracking-config';
import type { EcommerceTrackingEventInput } from '@/features/ecommerce/schemas/ecommerce.schema';

vi.mock('@/lib/db', () => ({ prisma: {} }));

/**
 * Regression coverage for the Meta integration audit fixes. Every block here
 * pins a defect that previously shipped silently:
 *  - a hardcoded Graph API version in the ecommerce CAPI delivery;
 *  - Page candidate pagination stopping at the first 100 Pages;
 *  - Page webhook subscriptions missing delivery/read fields;
 *  - identical credential-test fields for every platform;
 *  - Conversions API commerce fields placed at event level instead of
 *    custom_data, Purchase content_ids carrying item objects, and
 *    ViewContent content_name defaulting to the literal event name;
 *  - encryption readiness not being detectable before OAuth/connect.
 * Mocked responses only — these never claim live Meta verification.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function pageBody(ids: string[], afterCursor?: string) {
  return {
    data: ids.map((id) => ({ id, name: `Page ${id}`, access_token: `token-${id}` })),
    ...(afterCursor ? { paging: { cursors: { after: afterCursor }, next: `https://graph.facebook.com/EVIL?after=${afterCursor}` } } : {}),
  };
}

describe('centralized Graph API version', () => {
  afterEach(() => {
    delete process.env.META_GRAPH_API_VERSION;
  });

  it('defaults to the current supported version and honors the single env override', () => {
    delete process.env.META_GRAPH_API_VERSION;
    expect(metaGraphApiVersion()).toBe('v27.0');
    process.env.META_GRAPH_API_VERSION = 'v25.0';
    expect(metaGraphApiVersion()).toBe('v25.0');
    process.env.META_GRAPH_API_VERSION = 'not-a-version';
    expect(metaGraphApiVersion()).toBe('v27.0');
  });

  it('no Meta-facing source hardcodes a Graph version literal', () => {
    const root = process.cwd();
    const files = [
      'src/features/ecommerce/application/event-tracking-delivery.ts',
      'src/features/communications/infrastructure/meta-graph.ts',
      'src/features/communications/infrastructure/meta-config.ts',
      'src/features/communications/infrastructure/messaging/adapters.ts',
    ];
    for (const file of files) {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source, file).not.toMatch(/graph\.facebook\.com\/v\d+\.\d+|['"`]v\d{2}\.\d+['"`]/);
    }
    const delivery = readFileSync(join(root, 'src/features/ecommerce/application/event-tracking-delivery.ts'), 'utf8');
    expect(delivery).toContain("from '@/lib/meta-graph-version'");
    expect(delivery).toContain('metaGraphApiVersion()');
  });
});

describe('Page candidate pagination', () => {
  it('follows cursors beyond the first 100 Pages, dedupes, and uses constructed cursors only', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(String(url));
      const parsed = new URL(String(url));
      const after = parsed.searchParams.get('after');
      if (!after) {
        return jsonResponse(pageBody(['1', '2'], 'cursor-1'));
      }
      if (after === 'cursor-1') {
        // Page 2 repeats id 2 (dedupe target) and adds id 3.
        return jsonResponse(pageBody(['2', '3'], 'cursor-2'));
      }
      return jsonResponse(pageBody(['4']));
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const result = await client.fetchPageCandidates('user-token');
    expect(result.truncated).toBe(false);
    expect(result.candidates.map((candidate) => candidate.pageId)).toEqual(['1', '2', '3', '4']);
    // The second/third requests carry CONSTRUCTED after cursors; the
    // response's opaque paging.next URL is never fetched.
    expect(urls).toHaveLength(3);
    expect(urls[1]).toContain('after=cursor-1');
    expect(urls[2]).toContain('after=cursor-2');
    expect(urls.join('\n')).not.toContain('EVIL');
  });

  it('throws when pagination does not progress (repeated cursor)', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(pageBody(['1'], 'same-cursor')));
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(client.fetchPageCandidates('user-token')).rejects.toThrow(/did not progress/);
  });

  it('surfaces a later-page Graph error instead of silently returning a partial list', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(pageBody(['1'], 'cursor-1'));
      return jsonResponse({ error: { message: 'Session expired', code: 190 } }, 400);
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(client.fetchPageCandidates('user-token')).rejects.toThrow(/Session expired/);
  });

  it('reports truncation honestly when the page cap is reached', async () => {
    let page = 0;
    const fetchImpl = vi.fn(async () => {
      page += 1;
      return jsonResponse(pageBody([`p${page}`], `cursor-${page}`));
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const result = await client.fetchPageCandidates('user-token');
    expect(result.truncated).toBe(true);
    expect(result.candidates).toHaveLength(10);
  });
});

describe('Page webhook subscription fields', () => {
  it('subscribes messages, message_echoes, message_deliveries and message_reads', async () => {
    expect(PAGE_WEBHOOK_FIELDS).toEqual(['messages', 'message_echoes', 'message_deliveries', 'message_reads']);
    let body = '';
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      body = String(init?.body ?? '');
      return jsonResponse({ success: true });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await client.subscribePageWebhooks({ pageId: '111', pageAccessToken: 'page-token' });
    for (const field of PAGE_WEBHOOK_FIELDS) expect(body).toContain(field);
  });

  it('reads back installed-app subscriptions for verification', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/111/subscribed_apps');
      return jsonResponse({
        data: [
          { id: 'app-1', name: 'Other App', subscribed_fields: ['messages'] },
          { id: 'app-2', name: 'BMS', subscribed_fields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads'] },
        ],
      });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const subscriptions = await client.fetchPageAppSubscriptions({ pageId: '111', pageAccessToken: 'page-token' });
    expect(subscriptions).toEqual([
      { appId: 'app-1', subscribedFields: ['messages'] },
      { appId: 'app-2', subscribedFields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads'] },
    ]);
  });
});

describe('platform-specific connection tests', () => {
  it('requests platform-appropriate fields per platform', async () => {
    const seen: Record<string, string> = {};
    const fetchImpl = vi.fn(async (url: string) => {
      const parsed = new URL(String(url));
      const nodeId = parsed.pathname.split('/').pop();
      seen[nodeId ?? ''] = parsed.searchParams.get('fields') ?? '';
      return jsonResponse({ id: nodeId, name: 'X', username: 'handle', display_phone_number: '+8801', verified_name: 'Shop' });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await client.testConnection({ platform: 'MESSENGER', externalAccountId: 'page-1', accessToken: 't' });
    await client.testConnection({ platform: 'INSTAGRAM', externalAccountId: 'ig-1', accessToken: 't' });
    await client.testConnection({ platform: 'WHATSAPP', externalAccountId: 'phone-1', accessToken: 't' });
    expect(seen['page-1']).toBe('id,name');
    expect(seen['ig-1']).toBe('id,username,name');
    expect(seen['phone-1']).toContain('display_phone_number');
    expect(seen['phone-1']).toContain('verified_name');
  });

  it('lists a WABA phone numbers and subscribed apps for membership/subscription proof', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/phone_numbers')) {
        return jsonResponse({
          data: [
            { id: 'phone-1', display_phone_number: '+8801', verified_name: 'Shop' },
            { id: 'phone-2', display_phone_number: '+8802', verified_name: 'Shop 2' },
          ],
        });
      }
      return jsonResponse({ data: [{ id: 'app-9', name: 'BMS' }] });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const listed = await client.fetchWhatsAppPhoneNumbers({ wabaId: 'waba-1', accessToken: 't' });
    expect(listed.numbers.map((number) => number.id)).toEqual(['phone-1', 'phone-2']);
    expect(listed.truncated).toBe(false);
    const apps = await client.fetchWabaAppSubscriptions({ wabaId: 'waba-1', accessToken: 't' });
    expect(apps).toEqual([{ appId: 'app-9' }]);
  });
});

describe('encryption readiness configuration', () => {
  const original = process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY = original;
  });

  it('reports missing/invalid encryption key in missing[] and blocks configured state', () => {
    process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY = 'not-a-valid-key';
    const config = metaAppConfig();
    expect(config.encryptionReady).toBe(false);
    expect(config.missing).toContain('COURIER_CREDENTIALS_ENCRYPTION_KEY');
    expect(config.configured).toBe(false);
  });
});

function metaEvent(overrides: Partial<EcommerceTrackingEventInput>): EcommerceTrackingEventInput {
  return {
    platform: 'meta',
    event_name: 'PageView',
    event_id: 'evt-1',
    event_time: 1_700_000_000,
    ...overrides,
  } as EcommerceTrackingEventInput;
}

describe('Conversions API payload contract', () => {
  it('nests commerce fields in custom_data for every supported event', () => {
    for (const eventName of TRACKING_EVENT_NAMES) {
      const payload = buildTrackingPayload(
        metaEvent({
          event_name: eventName,
          search_string: 'red shoes',
          content_ids: ['SKU-1'],
          content_name: 'Red Shoes',
          content_type: 'product',
          value: 500,
          currency: 'BDT',
          order:
            eventName === 'Purchase'
              ? {
                  id: 'order-1',
                  code: 'ORD-1',
                  value: 1500,
                  currency: 'BDT',
                  items: [
                    { sku: 'SKU-1', quantity: 2, price: 500 },
                    { sku: 'SKU-2', quantity: 1, price: 500 },
                  ],
                }
              : undefined,
        }),
        'Example shop',
      ) as { data: Array<Record<string, unknown>> };
      const data = payload.data[0]!;
      // Mandatory event-level fields only — commerce keys must never leak to top level.
      for (const leaked of ['value', 'currency', 'content_ids', 'contents', 'search_string', 'content_name', 'content_type']) {
        expect(data, `${eventName} leaked ${leaked}`).not.toHaveProperty(leaked);
      }
      expect(data.event_name).toBe(eventName);
      expect(data.action_source).toBe('website');
      const custom = (data.custom_data ?? {}) as Record<string, unknown>;
      if (eventName === 'Search') expect(custom.search_string).toBe('red shoes');
      if (eventName === 'ViewContent') {
        expect(custom.content_ids).toEqual(['SKU-1']);
        expect(custom.content_name).toBe('Red Shoes');
        expect(custom.content_name).not.toBe('ViewContent');
      }
      if (eventName === 'Purchase') {
        expect(custom.value).toBe(1500);
        expect(typeof custom.value).toBe('number');
        expect(custom.currency).toBe('BDT');
        // content_ids are product/SKU ids — never item objects.
        expect(custom.content_ids).toEqual(['SKU-1', 'SKU-2']);
        expect(custom.contents).toEqual([
          { id: 'SKU-1', quantity: 2, item_price: 500 },
          { id: 'SKU-2', quantity: 1, item_price: 500 },
        ]);
      }
    }
  });

  it('never fabricates content_name from the event name', () => {
    const meta = DEFAULT_TRACKING_MAPPING.meta!;
    for (const name of ['ViewContent', 'Lead', 'Login', 'CompleteRegistration'] as const) {
      const fields = meta[name] ?? {};
      for (const config of Object.values(fields)) {
        expect(config.source).not.toBe('event.event_name');
      }
    }
  });

  it('keeps raw client ip/user-agent in user_data only when derived at ingest', () => {
    const withContext = buildTrackingPayload(
      metaEvent({ client_ip_address: '203.0.113.7', client_user_agent: 'Mozilla/5.0' }),
      'Example shop',
    ) as { data: Array<{ user_data: Record<string, unknown> }> };
    expect(withContext.data[0]!.user_data.client_ip_address).toBe('203.0.113.7');
    expect(withContext.data[0]!.user_data.client_user_agent).toBe('Mozilla/5.0');

    const without = buildTrackingPayload(metaEvent({}), 'Example shop') as { data: Array<Record<string, unknown>> };
    expect(without.data[0]).not.toHaveProperty('user_data');
  });

  it('user mappings cannot overwrite mandatory provider fields', () => {
    const mapping = {
      meta: {
        PageView: {
          event_name: { source: 'event.event_name' },
          'custom_data.event_name': { source: 'event.event_name' },
          value: { source: 'event.value' },
        },
      },
    };
    expect(() => validateTrackingDataMapping(mapping)).toThrow(/locked/i);
    const payload = buildTrackingPayload(metaEvent({ event_name: 'PageView', value: 42 }), 'Example shop', {
      meta: { PageView: { 'custom_data.value': { source: 'event.value', transform: 'money' } } },
    }) as { data: Array<Record<string, unknown>> };
    const data = payload.data[0]!;
    expect(data.event_name).toBe('PageView');
    expect(data).not.toHaveProperty('value');
    expect((data.custom_data as Record<string, unknown>).value).toBe(42);
  });

  it('normalizes legacy flat mappings into contract containers', () => {
    const normalized = validateTrackingDataMapping({
      meta: {
        Purchase: {
          value: { source: 'order.value', transform: 'money' },
          content_ids: { source: 'order.items', transform: 'json' },
        },
        ViewContent: { content_name: { source: 'event.content_name' } },
      },
      tiktok: {
        Purchase: { contents: { source: 'order.items', transform: 'json' }, 'context.user.email': { source: 'customer.email' } },
      },
    });
    expect(normalized.meta!.Purchase).toHaveProperty('custom_data.value');
    expect(normalized.meta!.Purchase).toHaveProperty('custom_data.content_ids');
    expect(normalized.meta!.Purchase).not.toHaveProperty('value');
    expect(normalized.meta!.ViewContent).toHaveProperty('custom_data.content_name');
    expect(normalized.tiktok!.Purchase).toHaveProperty('properties.contents');
    expect(normalized.tiktok!.Purchase).toHaveProperty('user.email');
    expect(normalized.tiktok!.Purchase).not.toHaveProperty('context.user.email');
  });
});
