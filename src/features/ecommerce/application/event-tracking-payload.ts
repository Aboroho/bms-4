import 'server-only';

import { Prisma } from '@prisma/client';
import { normalizePhone } from '@/lib/validation/phone';
import { sha256 } from '@/features/ecommerce/infrastructure/credentials';
import {
  type EcommerceTrackingEventInput,

} from '@/features/ecommerce/schemas/ecommerce.schema';
import { validateTrackingDataMapping, LOCKED_FIELDS, TrackingPlatform, TrackingEventName, TrackingDataMapping, DEFAULT_TRACKING_MAPPING, DEFAULT_TRACKING_TOGGLES, TRACKING_EVENT_NAMES } from './event-tracking-config';
export function safeConfigMapping(value: Prisma.JsonValue | null): TrackingDataMapping {
  if (!value) return DEFAULT_TRACKING_MAPPING;
  try { return validateTrackingDataMapping(value); }
  catch { return DEFAULT_TRACKING_MAPPING; }
}

export function safeEventToggles(value: Prisma.JsonValue | null): Record<TrackingEventName, boolean> {
  const output = { ...DEFAULT_TRACKING_TOGGLES };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [name, enabled] of Object.entries(value)) {
      if (TRACKING_EVENT_NAMES.includes(name as TrackingEventName) && typeof enabled === 'boolean') output[name as TrackingEventName] = enabled;
    }
  }
  return output;
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizedHashedPhone(value: string): string {
  const normalized = normalizePhone(value) ?? value.replace(/[^\d+]/g, '');
  return sha256(normalized);
}

export function eventSeconds(value: number | string | undefined): number {
  if (typeof value === 'number') return Math.floor(value > 10_000_000_000 ? value / 1000 : value);
  if (typeof value === 'string') return Math.floor(new Date(value).getTime() / 1000);
  return Math.floor(Date.now() / 1000);
}

export function readSource(source: string, event: EcommerceTrackingEventInput, siteName: string): unknown {
  if (source === 'site.name') return siteName;
  const [root, ...parts] = source.split('.');
  let value: unknown = root === 'event' ? event : root === 'customer' ? event.customer : root === 'order' ? event.order : undefined;
  for (const part of parts) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** Extracts product/SKU ids from an order-items-shaped value. */
export function extractItemIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) ids.push(item.trim());
    else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const id = record.sku ?? record.content_id ?? record.id ?? record.item_id;
      if (typeof id === 'string' && id.trim()) ids.push(id.trim());
      else if (typeof id === 'number' && Number.isFinite(id)) ids.push(String(id));
    }
  }
  return ids.length ? ids : undefined;
}

/**
 * Provider-shaped contents arrays from order items:
 *  - meta: [{ id, quantity, item_price }] (custom_data.contents)
 *  - tiktok: [{ content_id, content_type: 'product', quantity, price }]
 */
export function extractContents(value: unknown, platform: TrackingPlatform): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(value)) return undefined;
  const contents: Array<Record<string, unknown>> = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const rawId = record.sku ?? record.content_id ?? record.id ?? record.item_id;
    const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : null;
    if (!id) continue;
    const quantity = Number(record.quantity ?? 1);
    const price = Number(record.price ?? record.item_price ?? 0);
    contents.push(
      platform === 'tiktok'
        ? { content_id: id, content_type: 'product', quantity: Number.isFinite(quantity) ? quantity : 1, price: Number.isFinite(price) ? price : 0 }
        : { id, quantity: Number.isFinite(quantity) ? quantity : 1, item_price: Number.isFinite(price) ? price : 0 },
    );
  }
  return contents.length ? contents : undefined;
}

export function transformValue(value: unknown, transform: string | undefined, platform: TrackingPlatform = 'meta'): unknown {
  if (value === undefined || value === null) return undefined;
  if (!transform || transform === 'identity') return value;
  if (transform === 'trim') return typeof value === 'string' ? value.trim() : value;
  if (transform === 'lowercase') return typeof value === 'string' ? value.toLowerCase() : value;
  if (transform === 'uppercase') return typeof value === 'string' ? value.toUpperCase() : value;
  if (transform === 'sha256') return sha256(String(value));
  if (transform === 'number') {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }
  if (transform === 'money') {
    // Providers expect a JSON number for value/price — never a formatted string.
    const number = Number(value);
    return Number.isFinite(number) ? Number(number.toFixed(2)) : undefined;
  }
  if (transform === 'ids') return extractItemIds(value);
  if (transform === 'contents') return extractContents(value, platform);
  if (transform === 'json') return value;
  return undefined;
}

export function hashPersonalSource(value: unknown, source: string, platform: TrackingPlatform): unknown {
  if (typeof value !== 'string' || !source.startsWith('customer.') || platform === 'google') return value;
  if (source === 'customer.email') return sha256(normalizeEmail(value));
  if (source === 'customer.phone') return normalizedHashedPhone(value);
  return value;
}

export function setNestedValue(target: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const current = cursor[part];
    if (!current || typeof current !== 'object' || Array.isArray(current)) cursor[part] = {};
    cursor = cursor[part] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]] = value;
}

export function mappingValues(platform: TrackingPlatform, event: EcommerceTrackingEventInput, siteName: string, mapping: TrackingDataMapping) {
  const output: Record<string, unknown> = {};
  const fields = mapping[platform]?.[event.event_name] ?? {};
  for (const [field, config] of Object.entries(fields)) {
    if (LOCKED_FIELDS[platform].includes(field)) continue;
    const sourceValue = readSource(config.source, event, siteName);
    const selected = sourceValue === undefined || sourceValue === null ? config.defaultValue : sourceValue;
    if (selected === undefined) continue;
    const isHashedPersonalSource = platform !== 'google' &&
      (config.source === 'customer.email' || config.source === 'customer.phone');
    const personal = hashPersonalSource(selected, config.source, platform);
    const transformed = isHashedPersonalSource ? personal : transformValue(personal, config.transform, platform);
    if (transformed === undefined) continue;
    const value = platform === 'meta' && (field === 'user_data.em' || field === 'user_data.ph') && !Array.isArray(transformed)
      ? [transformed]
      : transformed;
    setNestedValue(output, field, value);
  }
  return output;
}

export function canonicalGoogleName(name: TrackingEventName): string {
  return ({
    PageView: 'page_view', ViewContent: 'view_item', Search: 'search', AddToCart: 'add_to_cart',
    RemoveFromCart: 'remove_from_cart', ViewCart: 'view_cart', InitiateCheckout: 'begin_checkout',
    AddPaymentInfo: 'add_payment_info', AddShippingInfo: 'add_shipping_info', Purchase: 'purchase',
    Login: 'login', Lead: 'generate_lead', CompleteRegistration: 'sign_up'
  }as const)[name];
}

export function buildTrackingPayload(input: EcommerceTrackingEventInput, siteName: string, mapping: TrackingDataMapping = DEFAULT_TRACKING_MAPPING): Record<string, unknown> {
  const platform = input.platform;
  const at = eventSeconds(input.event_time);
  const eventId = input.event_id;
  const mapped = mappingValues(platform, input, siteName, mapping);
  const emailHash = input.customer?.email ? sha256(normalizeEmail(input.customer.email)) : undefined;
  const phoneHash = input.customer?.phone ? normalizedHashedPhone(input.customer.phone) : undefined;

  if (platform === 'meta') {
    const userData = mapped.user_data && typeof mapped.user_data === 'object' && !Array.isArray(mapped.user_data) ? { ...(mapped.user_data as Record<string, unknown>) } : {};
    if (emailHash && userData.em === undefined) userData.em = [emailHash];
    if (phoneHash && userData.ph === undefined) userData.ph = [phoneHash];
    // Raw (never hashed, never fabricated): only present when derived from
    // the ingest request headers server-side.
    if (input.client_ip_address && userData.client_ip_address === undefined) userData.client_ip_address = input.client_ip_address;
    if (input.client_user_agent && userData.client_user_agent === undefined) userData.client_user_agent = input.client_user_agent;
    const customData = mapped.custom_data && typeof mapped.custom_data === 'object' && !Array.isArray(mapped.custom_data) ? { ...(mapped.custom_data as Record<string, unknown>) } : {};
    if (input.order?.value !== undefined && customData.value === undefined) customData.value = Number(input.order.value);
    if (input.value !== undefined && customData.value === undefined) customData.value = Number(input.value);
    if (customData.currency === undefined) customData.currency = input.order?.currency ?? input.currency ?? 'BDT';
    if (customData.content_ids === undefined && input.order?.items) {
      const ids = extractItemIds(input.order.items);
      if (ids) customData.content_ids = ids;
    }
    if (customData.contents === undefined && input.order?.items) {
      const contents = extractContents(input.order.items, 'meta');
      if (contents) customData.contents = contents;
    }
    if (customData.search_string === undefined && input.event_name === 'Search' && input.search_string) {
      customData.search_string = input.search_string;
    }
    // Mandatory provider fields are assembled FIRST and user mappings fill
    // only remaining keys — a mapping can never overwrite event identity,
    // user_data, custom_data or the source URL.
    const data: Record<string, unknown> = {
      event_name: input.event_name,
      event_time: at,
      event_id: eventId,
      action_source: 'website',
      ...(input.page_url ? { event_source_url: input.page_url } : {}),
      ...(Object.keys(userData).length ? { user_data: userData } : {}),
      ...(Object.keys(customData).length ? { custom_data: customData } : {}),
    };
    for (const [key, value] of Object.entries(mapped)) {
      if (!(key in data)) data[key] = value;
    }
    return { data: [data] };
  }

  if (platform === 'tiktok') {
    // Events API 2.0 event item: { event, event_time, event_id, user, page,
    // properties } — identifiers under user (email/phone SHA-256 hashed,
    // ip/user_agent raw), commerce data under properties.
    const mappedUser = mapped.user && typeof mapped.user === 'object' && !Array.isArray(mapped.user) ? { ...(mapped.user as Record<string, unknown>) } : {};
    const userData: Record<string, unknown> = { ...mappedUser };
    if (emailHash && userData.email === undefined) userData.email = emailHash;
    if (phoneHash && userData.phone === undefined) userData.phone = phoneHash;
    if (input.client_ip_address && userData.ip === undefined) userData.ip = input.client_ip_address;
    if (input.client_user_agent && userData.user_agent === undefined) userData.user_agent = input.client_user_agent;
    const properties = mapped.properties && typeof mapped.properties === 'object' && !Array.isArray(mapped.properties) ? { ...(mapped.properties as Record<string, unknown>) } : {};
    const value = input.order?.value ?? input.value;
    if (value !== undefined && properties.value === undefined) properties.value = Number(value);
    if (properties.currency === undefined) properties.currency = input.order?.currency ?? input.currency ?? 'BDT';
    if (properties.contents === undefined && input.order?.items) {
      const contents = extractContents(input.order.items, 'tiktok');
      if (contents) properties.contents = contents;
    }
    const page: Record<string, unknown> = mapped.page && typeof mapped.page === 'object' && !Array.isArray(mapped.page) ? { ...(mapped.page as Record<string, unknown>) } : {};
    if (input.page_url) page.url = input.page_url;
    if (input.referrer && page.referrer === undefined) page.referrer = input.referrer;
    const item: Record<string, unknown> = {
      event: input.event_name,
      event_time: at,
      event_id: eventId,
      ...(Object.keys(userData).length ? { user: userData } : {}),
      ...(Object.keys(page).length ? { page } : {}),
      ...(Object.keys(properties).length ? { properties } : {}),
    };
    for (const [key, mappedValue] of Object.entries(mapped)) {
      if (!(key in item)) item[key] = mappedValue;
    }
    return { event: item };
  }

  const params: Record<string, unknown> = { ...mapped };
  if (input.page_url && params.page_location === undefined) params.page_location = input.page_url;
  if (input.referrer && params.page_referrer === undefined) params.page_referrer = input.referrer;
  const value = input.order?.value ?? input.value;
  if (value !== undefined && params.value === undefined) params.value = Number(value);
  if (params.currency === undefined) params.currency = input.order?.currency ?? input.currency ?? 'BDT';
  if (input.event_name === 'Purchase' && params.transaction_id === undefined) {
    params.transaction_id = input.order?.id ?? input.order?.code ?? eventId;
  }
  if (input.order?.items && params.items === undefined) params.items = input.order.items.map((item) => ({ item_id: item.sku, quantity: item.quantity, price: Number(item.price) }));
  return {
    client_id: eventId,
    timestamp_micros: at * 1_000_000,
    events: [{ name: canonicalGoogleName(input.event_name), params }],
  };
}
