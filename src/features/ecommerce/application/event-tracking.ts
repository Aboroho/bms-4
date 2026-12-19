import 'server-only';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { normalizePhone } from '@/lib/validation/phone';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { decryptEcommerceSecret, encryptEcommerceSecret, sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import {
  ecommerceTrackingSettingsSchema,
  type EcommerceTrackingEventInput,
  type EcommerceTrackingSettingsInput,
} from '@/features/ecommerce/schemas/ecommerce.schema';
import type { SessionUser } from '@/lib/auth/session';

export type TrackingPlatform = 'meta' | 'google' | 'tiktok';
export type TrackingEventName = EcommerceTrackingEventInput['event_name'];
export type TrackingFieldMapping = { source: string; transform?: string; defaultValue?: unknown };
export type TrackingDataMapping = Record<string, Record<string, Record<string, TrackingFieldMapping>>>;

export const TRACKING_EVENT_NAMES: TrackingEventName[] = [
  'PageView', 'ViewContent', 'Search', 'AddToCart', 'RemoveFromCart', 'ViewCart',
  'InitiateCheckout', 'AddPaymentInfo', 'AddShippingInfo', 'Purchase', 'Login', 'Lead', 'CompleteRegistration',
];

export const DEFAULT_TRACKING_TOGGLES: Record<TrackingEventName, boolean> = {
  PageView: true,
  ViewContent: true,
  Search: true,
  AddToCart: true,
  RemoveFromCart: true,
  ViewCart: true,
  InitiateCheckout: true,
  AddPaymentInfo: true,
  AddShippingInfo: true,
  Purchase: true,
  Login: true,
  Lead: true,
  CompleteRegistration: true,
};

export const DEFAULT_TRACKING_MAPPING: TrackingDataMapping = {
  meta: {
    PageView: { event_name: { source: 'event.event_name', defaultValue: 'PageView' } },
    ViewContent: { content_name: { source: 'event.event_name', defaultValue: 'ViewContent' } },
    Search: { search_string: { source: 'event.search_string' } },
    AddToCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    RemoveFromCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    ViewCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    InitiateCheckout: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    AddPaymentInfo: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    AddShippingInfo: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    Purchase: { value: { source: 'order.value', transform: 'money' }, currency: { source: 'order.currency', defaultValue: 'BDT' }, content_ids: { source: 'order.items', transform: 'json' } },
    Lead: { content_name: { source: 'event.event_name', defaultValue: 'Lead' } },
    CompleteRegistration: { content_name: { source: 'event.event_name', defaultValue: 'CompleteRegistration' } },
    Login: { content_name: { source: 'event.event_name', defaultValue: 'Login' } },
  },
  google: {
    PageView: { page_location: { source: 'event.page_url' }, page_referrer: { source: 'event.referrer' } },
    ViewContent: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    Search: { search_term: { source: 'event.search_string' } },
    AddToCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    RemoveFromCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    ViewCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    InitiateCheckout: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    AddPaymentInfo: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    AddShippingInfo: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    Purchase: { value: { source: 'order.value', transform: 'money' }, currency: { source: 'order.currency', defaultValue: 'BDT' }, transaction_id: { source: 'order.id' } },
    Lead: {},
    CompleteRegistration: {},
    Login: {},
  },
  tiktok: {
    PageView: { page_url: { source: 'event.page_url' } },
    ViewContent: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    Search: { search_string: { source: 'event.search_string' } },
    AddToCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    RemoveFromCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    ViewCart: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    InitiateCheckout: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    AddPaymentInfo: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    AddShippingInfo: { value: { source: 'event.value', transform: 'money' }, currency: { source: 'event.currency', defaultValue: 'BDT' } },
    Purchase: { value: { source: 'order.value', transform: 'money' }, currency: { source: 'order.currency', defaultValue: 'BDT' }, contents: { source: 'order.items', transform: 'json' } },
    Lead: {},
    CompleteRegistration: {},
    Login: {},
  },
};

const ALLOWED_MAPPING_SOURCES = new Set([
  'event.event_id', 'event.event_name', 'event.event_time', 'event.page_url', 'event.referrer', 'event.search_string',
  'event.value', 'event.currency', 'customer.email', 'customer.phone', 'order.id', 'order.code', 'order.value',
  'order.currency', 'order.items', 'site.name',
]);
const ALLOWED_TRANSFORMS = new Set(['identity', 'trim', 'lowercase', 'uppercase', 'sha256', 'number', 'money', 'json']);
const LOCKED_FIELDS: Record<TrackingPlatform, string[]> = {
  meta: ['event_name', 'event_time', 'event_id', 'action_source'],
  google: ['client_id', 'events'],
  tiktok: ['event', 'event_time', 'event_id'],
};
const MAX_ATTEMPTS = 8;
const MAX_CONCURRENT_DELIVERIES = 10;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
const LEASE_MS = 2 * 60_000;

export function validateTrackingDataMapping(value: unknown): TrackingDataMapping {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Tracking mapping must be an object.');
  const input = value as Record<string, unknown>;
  for (const [platform, rawEvents] of Object.entries(input)) {
    if (!['meta', 'google', 'tiktok'].includes(platform) || !rawEvents || typeof rawEvents !== 'object' || Array.isArray(rawEvents)) {
      throw new ValidationError('Tracking mapping contains an unsupported platform or event map.');
    }
    for (const [eventName, rawFields] of Object.entries(rawEvents as Record<string, unknown>)) {
      if (!TRACKING_EVENT_NAMES.includes(eventName as TrackingEventName) || !rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) {
        throw new ValidationError('Tracking mapping contains an unsupported event or field map.');
      }
      for (const [field, rawField] of Object.entries(rawFields as Record<string, unknown>)) {
        if (!field || field.length > 80 || !rawField || typeof rawField !== 'object' || Array.isArray(rawField)) {
          throw new ValidationError('Tracking mapping contains an invalid field mapping.');
        }
        const mapping = rawField as Record<string, unknown>;
        if (LOCKED_FIELDS[platform as TrackingPlatform].includes(field)) {
          throw new ValidationError(`The required ${platform} field “${field}” is locked.`);
        }
        if (typeof mapping.source !== 'string' || !ALLOWED_MAPPING_SOURCES.has(mapping.source)) {
          throw new ValidationError(`The source for ${platform}.${eventName}.${field} is not allowed.`);
        }
        if (mapping.transform !== undefined && (typeof mapping.transform !== 'string' || !ALLOWED_TRANSFORMS.has(mapping.transform))) {
          throw new ValidationError(`The transform for ${platform}.${eventName}.${field} is not allowed.`);
        }
        if ((platform === 'meta' || platform === 'tiktok') &&
          (mapping.source === 'customer.email' || mapping.source === 'customer.phone') &&
          mapping.transform !== undefined && mapping.transform !== 'identity') {
          throw new ValidationError(`Personal data sources for ${platform} are automatically normalized and SHA-256 hashed; use identity.`);
        }
      }
    }
  }
  return value as TrackingDataMapping;
}

function safeConfigMapping(value: Prisma.JsonValue | null): TrackingDataMapping {
  if (!value) return DEFAULT_TRACKING_MAPPING;
  try { return validateTrackingDataMapping(value); }
  catch { return DEFAULT_TRACKING_MAPPING; }
}

function safeEventToggles(value: Prisma.JsonValue | null): Record<TrackingEventName, boolean> {
  const output = { ...DEFAULT_TRACKING_TOGGLES };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [name, enabled] of Object.entries(value)) {
      if (TRACKING_EVENT_NAMES.includes(name as TrackingEventName) && typeof enabled === 'boolean') output[name as TrackingEventName] = enabled;
    }
  }
  return output;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function normalizedHashedPhone(value: string): string {
  const normalized = normalizePhone(value) ?? value.replace(/[^\d+]/g, '');
  return sha256(normalized);
}

function eventSeconds(value: number | string | undefined): number {
  if (typeof value === 'number') return Math.floor(value > 10_000_000_000 ? value / 1000 : value);
  if (typeof value === 'string') return Math.floor(new Date(value).getTime() / 1000);
  return Math.floor(Date.now() / 1000);
}

function readSource(source: string, event: EcommerceTrackingEventInput, siteName: string): unknown {
  if (source === 'site.name') return siteName;
  const [root, ...parts] = source.split('.');
  let value: unknown = root === 'event' ? event : root === 'customer' ? event.customer : root === 'order' ? event.order : undefined;
  for (const part of parts) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function transformValue(value: unknown, transform: string | undefined): unknown {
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

function hashPersonalSource(value: unknown, source: string, platform: TrackingPlatform): unknown {
  if (typeof value !== 'string' || !source.startsWith('customer.') || platform === 'google') return value;
  if (source === 'customer.email') return sha256(normalizeEmail(value));
  if (source === 'customer.phone') return normalizedHashedPhone(value);
  return value;
}

function setNestedValue(target: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const current = cursor[part];
    if (!current || typeof current !== 'object' || Array.isArray(current)) cursor[part] = {};
    cursor = cursor[part] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]] = value;
}

function mappingValues(platform: TrackingPlatform, event: EcommerceTrackingEventInput, siteName: string, mapping: TrackingDataMapping) {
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

function canonicalGoogleName(name: TrackingEventName): string {
  return ({
    PageView: 'page_view', ViewContent: 'view_item', Search: 'search', AddToCart: 'add_to_cart',
    RemoveFromCart: 'remove_from_cart', ViewCart: 'view_cart', InitiateCheckout: 'begin_checkout',
    AddPaymentInfo: 'add_payment_info', AddShippingInfo: 'add_shipping_info', Purchase: 'purchase',
    Login: 'login', Lead: 'generate_lead', CompleteRegistration: 'sign_up',
  } as const)[name];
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

function readSettings(config: {
  metaEnabled: boolean; metaPixelId: string | null; metaAccessTokenEncrypted: string | null;
  googleEnabled: boolean; googleMeasurementId: string | null; googleApiSecretEncrypted: string | null;
  tiktokEnabled: boolean; tiktokPixelId: string | null; tiktokAccessTokenEncrypted: string | null;
  eventToggles: Prisma.JsonValue | null; dataMapping: Prisma.JsonValue | null;
}) {
  return {
    meta: { enabled: config.metaEnabled, pixelId: config.metaPixelId, secret: config.metaAccessTokenEncrypted },
    google: { enabled: config.googleEnabled, measurementId: config.googleMeasurementId, secret: config.googleApiSecretEncrypted },
    tiktok: { enabled: config.tiktokEnabled, pixelId: config.tiktokPixelId, secret: config.tiktokAccessTokenEncrypted },
    toggles: safeEventToggles(config.eventToggles),
    mapping: safeConfigMapping(config.dataMapping),
  };
}

export async function getPublicEcommerceTrackingConfig(context: Pick<EcommerceApiContext, 'siteId' | 'site'>) {
  const config = await prisma.ecommerceTrackingConfig.findUnique({ where: { siteId: context.siteId } });
  if (!config) return {
    site: { name: context.site.name, slug: context.site.slug },
    meta: { enabled: false, pixelId: null },
    google: { enabled: false, measurementId: null },
    tiktok: { enabled: false, pixelId: null },
    eventToggles: DEFAULT_TRACKING_TOGGLES,
  };
  const settings = readSettings(config);
  return {
    site: { name: context.site.name, slug: context.site.slug },
    meta: { enabled: settings.meta.enabled && Boolean(settings.meta.pixelId), pixelId: settings.meta.pixelId },
    google: { enabled: settings.google.enabled && Boolean(settings.google.measurementId), measurementId: settings.google.measurementId },
    tiktok: { enabled: settings.tiktok.enabled && Boolean(settings.tiktok.pixelId), pixelId: settings.tiktok.pixelId },
    eventToggles: settings.toggles,
  };
}

function platformEnabled(settings: ReturnType<typeof readSettings>, platform: TrackingPlatform): boolean {
  if (platform === 'google') return settings.google.enabled && Boolean(settings.google.secret) && Boolean(settings.google.measurementId);
  if (platform === 'meta') return settings.meta.enabled && Boolean(settings.meta.secret) && Boolean(settings.meta.pixelId);
  return settings.tiktok.enabled && Boolean(settings.tiktok.secret) && Boolean(settings.tiktok.pixelId);
}

type TrackingDeliveryContext = { siteId: string; site: { name: string } };

async function addEvent(context: TrackingDeliveryContext, input: EcommerceTrackingEventInput, orderId?: string | null) {
  const config = await prisma.ecommerceTrackingConfig.findUnique({ where: { siteId: context.siteId } });
  if (!config) return { accepted: false, disabled: true, duplicate: false };
  const settings = readSettings(config);
  if (!settings.toggles[input.event_name] || !platformEnabled(settings, input.platform)) return { accepted: false, disabled: true, duplicate: false };
  const payload = buildTrackingPayload(input, context.site.name, settings.mapping) as Prisma.InputJsonObject;
  try {
    await prisma.ecommerceTrackingEvent.create({
      data: { siteId: context.siteId, orderId: orderId ?? null, platform: input.platform, eventName: input.event_name, eventId: input.event_id, payload },
    });
    return { accepted: true, disabled: false, duplicate: false };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { accepted: true, disabled: false, duplicate: true };
    }
    throw error;
  }
}

export async function storeEcommerceTrackingEvent(context: EcommerceApiContext, input: EcommerceTrackingEventInput) {
  return addEvent(context, input);
}

export async function storeEcommerceTrackingEvents(context: EcommerceApiContext, events: EcommerceTrackingEventInput[]) {
  const results = [];
  for (const event of events) results.push(await addEvent(context, event));
  return { accepted: results.filter((result) => result.accepted).length, duplicates: results.filter((result) => result.duplicate).length, disabled: results.filter((result) => result.disabled).length };
}

export async function enqueueEcommercePurchaseEvent(context: TrackingDeliveryContext, orderId: string, eventId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, ecommerceOrder: { siteId: context.siteId } },
    select: {
      id: true, code: true, customerCollectable: true, customerPhone: true, customerAltPhone: true,
      ecommerceOrder: { select: { customerAccount: { select: { email: true } } } },
      lines: { select: { sku: true, quantity: true, unitPrice: true }, orderBy: { position: 'asc' } },
    },
  });
  if (!order) throw new NotFoundError('Ecommerce order');
  const shared = {
    event_name: 'Purchase' as const,
    event_id: eventId,
    event_time: Math.floor(Date.now() / 1000),
    currency: 'BDT' as const,
    value: Number(order.customerCollectable),
    customer: {
      ...(order.ecommerceOrder?.customerAccount?.email ? { email: order.ecommerceOrder.customerAccount.email } : {}),
      ...(order.customerPhone ? { phone: order.customerPhone } : order.customerAltPhone ? { phone: order.customerAltPhone } : {}),
    },
    order: {
      id: order.id,
      code: order.code,
      value: Number(order.customerCollectable),
      currency: 'BDT' as const,
      items: order.lines.map((line) => ({ sku: line.sku, quantity: line.quantity, price: Number(line.unitPrice) })),
    },
  };
  for (const platform of ['meta', 'google', 'tiktok'] as const) {
    await addEvent(context, { ...shared, platform }, order.id);
  }
}

export async function enqueueEcommercePurchaseEventForSite(siteId: string, orderId: string, eventId: string) {
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  await enqueueEcommercePurchaseEvent({ siteId, site }, orderId, eventId);
}

function maskValue(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

export async function getEcommerceTrackingSettings(user: SessionUser, siteId: string) {
  if (!user.isAdministrator && !user.permissions.has('ecommerce.tracking.view')) throw new ForbiddenError('You do not have permission to view Ecommerce tracking settings.');
  const [config, analyticsConfig] = await Promise.all([
    prisma.ecommerceTrackingConfig.findUnique({ where: { siteId } }),
    prisma.ecommerceAnalyticsConfig.findUnique({ where: { siteId }, select: { publicTokenHash: true } }),
  ]);
  const publicTrackingTokenConfigured = Boolean(analyticsConfig?.publicTokenHash);
  if (!config) return {
    siteId, meta: { enabled: false, pixelId: null, accessTokenConfigured: false },
    google: { enabled: false, measurementId: null, apiSecretConfigured: false },
    tiktok: { enabled: false, pixelId: null, accessTokenConfigured: false },
    eventToggles: DEFAULT_TRACKING_TOGGLES, dataMapping: DEFAULT_TRACKING_MAPPING, version: 0,
    publicTrackingTokenConfigured,
  };
  return {
    siteId,
    publicTrackingTokenConfigured,
    meta: { enabled: config.metaEnabled, pixelId: maskValue(config.metaPixelId), accessTokenConfigured: Boolean(config.metaAccessTokenEncrypted) },
    google: { enabled: config.googleEnabled, measurementId: maskValue(config.googleMeasurementId), apiSecretConfigured: Boolean(config.googleApiSecretEncrypted) },
    tiktok: { enabled: config.tiktokEnabled, pixelId: maskValue(config.tiktokPixelId), accessTokenConfigured: Boolean(config.tiktokAccessTokenEncrypted) },
    eventToggles: safeEventToggles(config.eventToggles),
    dataMapping: safeConfigMapping(config.dataMapping),
    version: config.version,
  };
}

export async function updateEcommerceTrackingSettings(user: SessionUser, rawInput: EcommerceTrackingSettingsInput) {
  if (!user.isAdministrator && !user.permissions.has('ecommerce.manage')) throw new ForbiddenError('You do not have permission to manage Ecommerce tracking settings.');
  const input = ecommerceTrackingSettingsSchema.parse(rawInput);
  const existing = await prisma.ecommerceTrackingConfig.findUnique({ where: { siteId: input.siteId } });
  if (!await prisma.ecommerceSite.findUnique({ where: { id: input.siteId }, select: { id: true } })) throw new NotFoundError('Ecommerce site');
  const mapping = input.resetMapping ? DEFAULT_TRACKING_MAPPING : input.dataMapping ? validateTrackingDataMapping(input.dataMapping) : existing?.dataMapping ?? DEFAULT_TRACKING_MAPPING;
  const toggles = input.eventToggles ?? safeEventToggles(existing?.eventToggles ?? null);
  const data: Prisma.EcommerceTrackingConfigUncheckedUpdateInput = { version: { increment: 1 } };
  const create: Prisma.EcommerceTrackingConfigUncheckedCreateInput = {
    siteId: input.siteId,
    eventToggles: toggles as Prisma.InputJsonObject,
    dataMapping: mapping as Prisma.InputJsonObject,
  };
  const upsertString = <K extends 'metaPixelId' | 'metaAccessTokenEncrypted' | 'googleMeasurementId' | 'googleApiSecretEncrypted' | 'tiktokPixelId' | 'tiktokAccessTokenEncrypted'>(key: K, value: string | null | undefined) => {
    if (value === undefined) return;
    data[key] = value as never;
    create[key] = value as never;
  };
  const secretValue = (value: string | undefined, clear: boolean | undefined, current: string | null) => {
    if (value !== undefined && value.length) return encryptEcommerceSecret(value);
    if (clear) return null;
    return current;
  };
  if (input.meta) {
    data.metaEnabled = input.meta.enabled; create.metaEnabled = input.meta.enabled;
    upsertString('metaPixelId', input.meta.pixelId === undefined ? existing?.metaPixelId : input.meta.pixelId || null);
    upsertString('metaAccessTokenEncrypted', secretValue(input.meta.accessToken, input.meta.clearAccessToken, existing?.metaAccessTokenEncrypted ?? null));
  }
  if (input.google) {
    data.googleEnabled = input.google.enabled; create.googleEnabled = input.google.enabled;
    upsertString('googleMeasurementId', input.google.measurementId === undefined ? existing?.googleMeasurementId : input.google.measurementId || null);
    upsertString('googleApiSecretEncrypted', secretValue(input.google.apiSecret, input.google.clearApiSecret, existing?.googleApiSecretEncrypted ?? null));
  }
  if (input.tiktok) {
    data.tiktokEnabled = input.tiktok.enabled; create.tiktokEnabled = input.tiktok.enabled;
    upsertString('tiktokPixelId', input.tiktok.pixelId === undefined ? existing?.tiktokPixelId : input.tiktok.pixelId || null);
    upsertString('tiktokAccessTokenEncrypted', secretValue(input.tiktok.accessToken, input.tiktok.clearAccessToken, existing?.tiktokAccessTokenEncrypted ?? null));
  }
  if (input.eventToggles || input.resetMapping || input.dataMapping) {
    data.eventToggles = toggles as Prisma.InputJsonObject;
    create.eventToggles = toggles as Prisma.InputJsonObject;
    data.dataMapping = mapping as Prisma.InputJsonObject;
    create.dataMapping = mapping as Prisma.InputJsonObject;
  }
  const saved = await prisma.ecommerceTrackingConfig.upsert({ where: { siteId: input.siteId }, create, update: data });
  await recordActivity(prisma, user, {
    module: 'ecommerce', action: 'TRACKING_SETTINGS_UPDATE', entityType: 'EcommerceSite', entityId: input.siteId,
    beforeData: existing ? {
      metaEnabled: existing.metaEnabled, googleEnabled: existing.googleEnabled, tiktokEnabled: existing.tiktokEnabled,
      eventToggles: existing.eventToggles, dataMapping: existing.dataMapping,
    } : null,
    afterData: {
      metaEnabled: saved.metaEnabled, googleEnabled: saved.googleEnabled, tiktokEnabled: saved.tiktokEnabled,
      eventToggles: saved.eventToggles, dataMapping: saved.dataMapping,
      metaAccessTokenConfigured: Boolean(saved.metaAccessTokenEncrypted), googleApiSecretConfigured: Boolean(saved.googleApiSecretEncrypted),
      tiktokAccessTokenConfigured: Boolean(saved.tiktokAccessTokenEncrypted),
    },
    reason: 'Tracking credentials are stored encrypted and never included in the audit snapshot.',
  });
  return { siteId: input.siteId, updated: true, version: saved.version };
}

function parsePayload(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function previewEcommerceTrackingMapping(user: SessionUser, input: { siteId: string; platform: TrackingPlatform; eventName: TrackingEventName; mapping?: TrackingDataMapping }) {
  if (!user.isAdministrator && !user.permissions.has('ecommerce.manage')) throw new ForbiddenError('You do not have permission to preview Ecommerce tracking mappings.');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: input.siteId }, select: { name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const example: EcommerceTrackingEventInput = {
    platform: input.platform,
    event_name: input.eventName,
    event_id: 'preview_event_id',
    page_url: 'https://store.example.test/products/example',
    referrer: 'https://store.example.test/',
    search_string: 'sample product',
    value: 1200,
    currency: 'BDT',
    customer: { email: 'customer@example.test', phone: '+8801700000000' },
    order: { id: 'preview-order-id', code: 'ORD-PREVIEW', value: 1200, currency: 'BDT', items: [{ sku: 'SAMPLE-1', quantity: 1, price: 1200 }] },
  };
  const mapping = input.mapping ? validateTrackingDataMapping(input.mapping) : DEFAULT_TRACKING_MAPPING;
  return { platform: input.platform, eventName: input.eventName, payload: buildTrackingPayload(example, site.name, mapping), note: 'Preview values are synthetic; Meta and TikTok personal data is normalized and SHA-256 hashed.' };
}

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
  if (!user.isAdministrator && !user.permissions.has('ecommerce.manage')) throw new ForbiddenError('You do not have permission to test Ecommerce tracking.');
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
  if (!user.isAdministrator && !user.permissions.has('ecommerce.tracking.view')) throw new ForbiddenError('You do not have permission to view Ecommerce tracking events.');
  const events = await prisma.ecommerceTrackingEvent.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: 100,
    select: { id: true, platform: true, eventName: true, eventId: true, status: true, attempts: true, nextAttemptAt: true, lastHttpStatus: true, lastError: true, deliveredAt: true, createdAt: true },
  });
  return events.map((event) => ({ ...event, nextAttemptAt: event.nextAttemptAt.toISOString(), deliveredAt: event.deliveredAt?.toISOString() ?? null, createdAt: event.createdAt.toISOString() }));
}

export async function retryEcommerceTrackingEvent(user: SessionUser, siteId: string, eventId: string) {
  if (!user.isAdministrator && !user.permissions.has('ecommerce.tracking.retry')) throw new ForbiddenError('You do not have permission to retry Ecommerce tracking events.');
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
