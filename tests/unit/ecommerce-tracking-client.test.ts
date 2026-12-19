import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEcommerceTrackingClient, type PublicEcommerceTrackingConfig } from '@/features/ecommerce/ui/tracking-client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Ecommerce browser tracking client', () => {
  it('gates events on consent and strips URL query/fragment before browser and server delivery', async () => {
    const windowStub = {
      location: {
        origin: 'https://shop.example.test',
        href: 'https://shop.example.test/product?session=private#section',
      },
    } as unknown as Window;
    const scripts: Array<{ async?: boolean; src?: string }> = [];
    const documentStub = {
      referrer: 'https://search.example.test/results?q=private#top',
      createElement: vi.fn(() => ({ async: false, src: '' })),
      head: {
        appendChild: vi.fn((script: { async?: boolean; src?: string }) => {
          scripts.push(script);
          return script;
        }),
      },
    } as unknown as Document;
    vi.stubGlobal('window', windowStub);
    vi.stubGlobal('document', documentStub);

    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init) throw new Error('Expected a tracking request.');
      requests.push({ url: input instanceof Request ? input.url : input.toString(), init });
      return new Response('{"ok":true}', { status: 202, headers: { 'content-type': 'application/json' } });
    });
    const config: PublicEcommerceTrackingConfig = {
      meta: { enabled: false, pixelId: null },
      google: { enabled: true, measurementId: 'G-UNIT-TRACKING' },
      tiktok: { enabled: false, pixelId: null },
      eventToggles: { PageView: true, ViewCart: true },
    };
    const client = createEcommerceTrackingClient({
      apiBaseUrl: 'https://api.example.test/api/ecommerce/v1',
      publicTrackingKey: `ec_track_${'T'.repeat(43)}`,
      config,
      fetcher,
    });

    client.initialize(false);
    await expect(client.track({ event_name: 'PageView', event_id: 'consent-denied' })).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();

    client.initialize(true);
    await expect(client.track({
      event_name: 'PageView',
      event_id: 'sanitized-event',
      page_url: 'https://shop.example.test/product?email=private%40example.test#section',
      referrer: 'https://search.example.test/results?q=private#top',
    })).resolves.toMatchObject({ accepted: 1, eventId: 'sanitized-event' });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(requests[0]?.url).toBe('https://api.example.test/api/ecommerce/v1/tracking/events');
    const body = JSON.parse(String(requests[0]?.init.body)) as { page_url: string; referrer: string };
    expect(body.page_url).toBe('https://shop.example.test/product');
    expect(body.referrer).toBe('https://search.example.test/results');

    const dataLayer = (windowStub as unknown as { dataLayer?: unknown[][] }).dataLayer ?? [];
    const eventCall = dataLayer.find((entry) => entry[0] === 'event');
    expect(eventCall?.[1]).toBe('page_view');
    expect(eventCall?.[2]).toMatchObject({
      page_location: 'https://shop.example.test/product',
      page_referrer: 'https://search.example.test/results',
    });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.src).toContain('G-UNIT-TRACKING');

    await client.track({ event_name: 'ViewCart', event_id: 'view-cart-event' });
    expect(dataLayer.some((entry) => entry[0] === 'event' && entry[1] === 'view_cart')).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);

    await expect(client.track({ event_name: 'PageView', page_url: 'https://attacker.example/private' })).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
