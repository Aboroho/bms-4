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

export function transformValue(value: unknown, transform: string | undefined): unknown {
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
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(2) : undefined;
  }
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
    const transformed = isHashedPersonalSource ? personal : transformValue(personal, config.transform);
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
    const userData = mapped.user_data && typeof mapped.user_data === 'object' ? mapped.user_data as Record<string, unknown> : {};
    if (emailHash && userData.em === undefined) userData.em = [emailHash];
    if (phoneHash && userData.ph === undefined) userData.ph = [phoneHash];
    const customData = mapped.custom_data && typeof mapped.custom_data === 'object' ? mapped.custom_data as Record<string, unknown> : {};
    if (input.order?.value !== undefined && customData.value === undefined) customData.value = Number(input.order.value);
    if (input.value !== undefined && customData.value === undefined) customData.value = Number(input.value);
    if (customData.currency === undefined) customData.currency = input.order?.currency ?? input.currency ?? 'BDT';
    const data: Record<string, unknown> = {
      event_name: input.event_name,
      event_time: at,
      event_id: eventId,
      action_source: 'website',
      ...(input.page_url ? { event_source_url: input.page_url } : {}),
      ...(Object.keys(userData).length ? { user_data: userData } : {}),
      ...(Object.keys(customData).length ? { custom_data: customData } : {}),
      ...mapped,
    };
    // Provider-required fields are intentionally immutable in mapping settings.
    data.event_name = input.event_name;
    data.event_time = at;
    data.event_id = eventId;
    data.action_source = 'website';
    return { data: [data] };
  }

  if (platform === 'tiktok') {
    const user = mapped.context && typeof mapped.context === 'object' ? mapped.context as Record<string, unknown> : {};
    const userData = user.user && typeof user.user === 'object' ? user.user as Record<string, unknown> : {};
    if (emailHash && userData.email === undefined) userData.email = emailHash;
    if (phoneHash && userData.phone === undefined) userData.phone = phoneHash;
    user.user = userData;
    const properties = mapped.properties && typeof mapped.properties === 'object' ? mapped.properties as Record<string, unknown> : {};
    const value = input.order?.value ?? input.value;
    if (value !== undefined && properties.value === undefined) properties.value = Number(value);
    if (properties.currency === undefined) properties.currency = input.order?.currency ?? input.currency ?? 'BDT';
    const data: Record<string, unknown> = {
      event: input.event_name,
      event_time: at,
      event_id: eventId,
      context: { ...user, ...(input.page_url ? { page: { ...(user.page as object ?? {}), url: input.page_url, ...(input.referrer ? { referrer: input.referrer } : {}) } } : {}) },
      properties,
      ...mapped,
    };
    data.event = input.event_name;
    data.event_time = at;
    data.event_id = eventId;
    return { event: data };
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
