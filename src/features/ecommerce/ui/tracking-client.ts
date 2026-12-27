export type ClientTrackingEventName = Exclude<
  'PageView' | 'ViewContent' | 'Search' | 'AddToCart' | 'RemoveFromCart' | 'ViewCart' | 'InitiateCheckout' | 'AddPaymentInfo' | 'AddShippingInfo' | 'Purchase' | 'Login' | 'Lead' | 'CompleteRegistration',
  'Purchase'
>;

export type PublicEcommerceTrackingConfig = {
  meta: { enabled: boolean; pixelId: string | null };
  google: { enabled: boolean; measurementId: string | null };
  tiktok: { enabled: boolean; pixelId: string | null };
  eventToggles: Record<string, boolean>;
};

export type ClientTrackingEvent = {
  event_name: ClientTrackingEventName;
  event_id?: string;
  page_url?: string;
  referrer?: string;
  /** Search events: the visitor's search text (e.g. for custom_data.search_string). */
  search_string?: string;
  /** Product/SKU ids this event refers to (ViewContent, cart and checkout events). */
  content_ids?: string[];
  content_name?: string;
  content_type?: string;
  value?: number | string;
  currency?: 'BDT';
};

type TrackingWindow = Window & {
  fbq?: ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue?: unknown[]; loaded?: boolean; version?: string; push?: (...args: unknown[]) => void };
  gtag?: (...args: unknown[]) => void;
  dataLayer?: IArguments[];
  ttq?: {
    load?: (id: string) => void;
    page?: () => void;
    track?: (name: string, properties?: Record<string, unknown>, options?: Record<string, unknown>) => void;
    enableCookie?: () => void;
    disableCookie?: () => void;
    [key: string]: unknown;
  };
};

const browserEvents: readonly ClientTrackingEventName[] = [
  'PageView', 'ViewContent', 'Search', 'AddToCart', 'RemoveFromCart', 'ViewCart', 'InitiateCheckout', 'AddPaymentInfo', 'AddShippingInfo', 'Login', 'Lead', 'CompleteRegistration',
];

function randomId(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function eventId(): string {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : randomId();
}

function sanitizePageUrl(value: string, expectedOrigin: string): string | null {
  try {
    const url = new URL(value, expectedOrigin);
    if (url.protocol !== 'https:' || url.username || url.password || url.origin !== expectedOrigin) return null;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function sanitizeReferrer(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return undefined;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

function idsForTab(): { visitorId: string; sessionId: string } | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  const visitorKey = 'bms_ec_visitor_v1';
  const sessionKey = 'bms_ec_session_v1';
  const lastActiveKey = 'bms_ec_last_active_v1';
  const now = Date.now();
  const lastActive = Number(window.sessionStorage.getItem(lastActiveKey) ?? 0);
  let visitorId = window.sessionStorage.getItem(visitorKey);
  let sessionId = window.sessionStorage.getItem(sessionKey);
  if (!visitorId) {
    visitorId = randomId();
    window.sessionStorage.setItem(visitorKey, visitorId);
  }
  if (!sessionId || !Number.isFinite(lastActive) || now - lastActive > 30 * 60_000) {
    sessionId = randomId();
    window.sessionStorage.setItem(sessionKey, sessionId);
  }
  window.sessionStorage.setItem(lastActiveKey, String(now));
  return { visitorId, sessionId };
}

const loadedMetaPixels = new Set<string>();
const configuredGoogleTags = new Set<string>();

function loadMetaPixel(pixelId: string): void {
  const w = window as TrackingWindow;
  if (!w.fbq) {
    const fbq = ((...args: unknown[]) => {
      if (fbq.callMethod) fbq.callMethod(...args);
      else (fbq.queue ??= []).push(args);
    }) as NonNullable<TrackingWindow['fbq']>;
    fbq.queue = [];
    fbq.loaded = true;
    fbq.version = '2.0';
    fbq.push = (...args: unknown[]) => fbq(...args);
    w.fbq = fbq;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
  }
  if (!loadedMetaPixels.has(pixelId)) {
    w.fbq('init', pixelId);
    loadedMetaPixels.add(pixelId);
  }
  w.fbq('consent', 'grant');
}

function loadGoogleTag(measurementId: string): void {
  const w = window as TrackingWindow;
  if (!w.gtag) {
    w.dataLayer = w.dataLayer ?? [];
    w.gtag = (...args: unknown[]) => { w.dataLayer!.push(args as unknown as IArguments); };
    w.gtag('js', new Date());
    w.gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.appendChild(script);
  }
  w.gtag('consent', 'update', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
  if (!configuredGoogleTags.has(measurementId)) {
    w.gtag('config', measurementId, { send_page_view: false });
    configuredGoogleTags.add(measurementId);
  }
}

const loadedTikTokPixels = new Set<string>();

function loadTikTokPixel(pixelId: string): void {
  const w = window as TrackingWindow;
  if (!w.ttq) {
    const queue: Array<[string, ...unknown[]]> = [];
    const methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie'];
    const ttq = queue as unknown as NonNullable<TrackingWindow['ttq']> & {
      methods: string[];
      _i: Record<string, unknown[]>;
      _t: Record<string, number>;
      _o: Record<string, unknown>;
      instance: (id: string) => unknown[];
    };
    ttq.methods = methods;
    ttq._i = {};
    ttq._t = {};
    ttq._o = {};
    for (const method of methods) {
      ttq[method] = (...args: unknown[]) => queue.push([method, ...args]);
    }
    ttq.instance = (id) => {
      const instance = (ttq._i[id] ??= []);
      for (const method of methods) {
        (instance as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => instance.push([method, ...args] as unknown);
      }
      return instance;
    };
    ttq.load = (id) => {
      ttq._i[id] = ttq._i[id] ?? [];
      ttq._t[id] = Date.now();
      ttq._o[id] = {};
      const script = document.createElement('script');
      script.async = true;
      script.src = `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`;
      document.head.appendChild(script);
    };
    w.ttq = ttq;
  }
  w.ttq.enableCookie?.();
  if (loadedTikTokPixels.has(pixelId)) return;
  loadedTikTokPixels.add(pixelId);
  w.ttq.load?.(pixelId);
  w.ttq.page?.();
}

const GOOGLE_EVENT_NAMES: Record<ClientTrackingEventName, string> = {
  PageView: 'page_view',
  ViewContent: 'view_item',
  Search: 'search',
  AddToCart: 'add_to_cart',
  RemoveFromCart: 'remove_from_cart',
  ViewCart: 'view_cart',
  InitiateCheckout: 'begin_checkout',
  AddPaymentInfo: 'add_payment_info',
  AddShippingInfo: 'add_shipping_info',
  Login: 'login',
  Lead: 'generate_lead',
  CompleteRegistration: 'sign_up',
};

function browserTrack(platform: 'meta' | 'google' | 'tiktok', config: PublicEcommerceTrackingConfig, event: ClientTrackingEvent, id: string) {
  const w = window as TrackingWindow;
  const properties = {
    ...(event.value !== undefined ? { value: Number(event.value) } : {}),
    ...(event.currency ? { currency: event.currency } : {}),
    ...(event.content_ids?.length ? { content_ids: event.content_ids } : {}),
    ...(event.content_name ? { content_name: event.content_name } : {}),
    ...(event.content_type ? { content_type: event.content_type } : {}),
    ...(event.search_string ? { search_string: event.search_string } : {}),
  };
  if (platform === 'meta' && config.meta.enabled && config.meta.pixelId && w.fbq) {
    w.fbq('track', event.event_name, properties, { eventID: id });
  }
  if (platform === 'google' && config.google.enabled && config.google.measurementId && w.gtag) {
    w.gtag('event', GOOGLE_EVENT_NAMES[event.event_name], {
      ...properties,
      ...(event.search_string ? { search_term: event.search_string } : {}),
      event_id: id,
      page_location: event.page_url,
      page_referrer: event.referrer,
    });
  }
  if (platform === 'tiktok' && config.tiktok.enabled && config.tiktok.pixelId && w.ttq?.track) {
    w.ttq.track(event.event_name, properties, { event_id: id });
  }
}

/**
 * Creates a storefront tracking client. It never sends a secret provider token,
 * customer details, order IDs, or purchase claims from the browser. Call
 * initialize(true) only after the storefront's consent flow grants tracking.
 */
export function createEcommerceTrackingClient(options: {
  apiBaseUrl: string;
  publicTrackingKey: string;
  config: PublicEcommerceTrackingConfig;
  fetcher?: typeof fetch;
}) {
  const base = new URL(options.apiBaseUrl);
  if (base.protocol !== 'https:' || base.username || base.password) throw new Error('Ecommerce tracking requires a public HTTPS API base URL.');
  base.pathname = `${base.pathname.replace(/\/$/, '')}/`;
  const fetcher = options.fetcher ?? fetch;
  let consent = false;

  const initialize = (consentGranted: boolean) => {
    consent = consentGranted;
    if (typeof window === 'undefined') return;
    const w = window as TrackingWindow;
    if (!consent) {
      w.fbq?.('consent', 'revoke');
      w.gtag?.('consent', 'update', { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
      w.ttq?.disableCookie?.();
      return;
    }
    if (options.config.meta.enabled && options.config.meta.pixelId) loadMetaPixel(options.config.meta.pixelId);
    if (options.config.google.enabled && options.config.google.measurementId) loadGoogleTag(options.config.google.measurementId);
    if (options.config.tiktok.enabled && options.config.tiktok.pixelId) loadTikTokPixel(options.config.tiktok.pixelId);
  };

  const heartbeat = async (): Promise<boolean> => {
    if (!consent) return false;
    const ids = idsForTab();
    if (!ids) return false;
    try {
      const response = await fetcher(new URL('tracking/heartbeat', base), {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-ecommerce-public-tracking-key': options.publicTrackingKey },
        body: JSON.stringify(ids),
        keepalive: true,
      });
      return response.ok;
    } catch { return false; }
  };

  const track = async (input: ClientTrackingEvent): Promise<{ accepted: number; eventId: string } | null> => {
    if (!consent || typeof window === 'undefined' || !browserEvents.includes(input.event_name) || options.config.eventToggles[input.event_name] === false) return null;
    const pageUrl = sanitizePageUrl(input.page_url ?? window.location.href, window.location.origin);
    if (!pageUrl) return null;
    const referrer = sanitizeReferrer(input.referrer ?? (typeof document !== 'undefined' ? document.referrer : undefined));
    const id = input.event_id?.trim() || eventId();
    const event: ClientTrackingEvent = { ...input, event_id: id, page_url: pageUrl, referrer };
    let accepted = 0;
    for (const platform of ['meta', 'google', 'tiktok'] as const) {
      if (!consent) break;
      const enabled = platform === 'meta' ? options.config.meta.enabled && Boolean(options.config.meta.pixelId)
        : platform === 'google' ? options.config.google.enabled && Boolean(options.config.google.measurementId)
          : options.config.tiktok.enabled && Boolean(options.config.tiktok.pixelId);
      if (!enabled) continue;
      if (typeof window !== 'undefined') browserTrack(platform, options.config, event, id);
      try {
        const response = await fetcher(new URL('tracking/events', base), {
          method: 'POST',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          headers: { 'content-type': 'application/json', 'x-ecommerce-public-tracking-key': options.publicTrackingKey },
          body: JSON.stringify({
            platform,
            event_name: event.event_name,
            event_id: id,
            event_time: Math.floor(Date.now() / 1000),
            ...(event.page_url ? { page_url: event.page_url } : {}),
            ...(event.referrer ? { referrer: event.referrer } : {}),
            ...(event.search_string ? { search_string: event.search_string } : {}),
            ...(event.content_ids?.length ? { content_ids: event.content_ids } : {}),
            ...(event.content_name ? { content_name: event.content_name } : {}),
            ...(event.content_type ? { content_type: event.content_type } : {}),
            ...(event.value !== undefined ? { value: event.value } : {}),
            ...(event.currency ? { currency: event.currency } : {}),
          }),
          keepalive: true,
        });
        if (response.ok) accepted += 1;
      } catch { /* tracking is best-effort and must never interfere with checkout */ }
    }
    return { accepted, eventId: id };
  };

  const startHeartbeat = (intervalMs = 90_000) => {
    if (!consent || typeof window === 'undefined') return () => undefined;
    void heartbeat();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void heartbeat();
    }, Math.max(30_000, intervalMs));
    const onVisibility = () => { if (document.visibilityState === 'visible') void heartbeat(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  };

  return { initialize, heartbeat, track, startHeartbeat };
}
