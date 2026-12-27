import 'server-only';

import { ValidationError } from '@/lib/errors';
import {
  type EcommerceTrackingEventInput,

} from '@/features/ecommerce/schemas/ecommerce.schema';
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

/**
 * Default field mappings per platform.
 *
 * Meta (Conversions API): event-level fields are ONLY event_name, event_time,
 * event_id, action_source, event_source_url, user_data and custom_data —
 * everything else (value, currency, content_ids, contents, search_string,
 * content_name, …) MUST be nested inside custom_data. Identifiers belong in
 * user_data. The builder (event-tracking-payload.ts) also backfills sane
 * custom_data defaults, so a merchant mapping that omits a key degrades to
 * the correct contract shape instead of a malformed event.
 */
export const DEFAULT_TRACKING_MAPPING: TrackingDataMapping = {
  meta: {
    PageView: {},
    ViewContent: {
      'custom_data.content_ids': { source: 'event.content_ids', transform: 'json' },
      'custom_data.content_name': { source: 'event.content_name' },
      'custom_data.content_type': { source: 'event.content_type' },
      'custom_data.value': { source: 'event.value', transform: 'money' },
      'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    Search: { 'custom_data.search_string': { source: 'event.search_string' } },
    AddToCart: {
      'custom_data.content_ids': { source: 'event.content_ids', transform: 'json' },
      'custom_data.content_type': { source: 'event.content_type' },
      'custom_data.value': { source: 'event.value', transform: 'money' },
      'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    RemoveFromCart: {
      'custom_data.content_ids': { source: 'event.content_ids', transform: 'json' },
      'custom_data.content_type': { source: 'event.content_type' },
      'custom_data.value': { source: 'event.value', transform: 'money' },
      'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    ViewCart: { 'custom_data.value': { source: 'event.value', transform: 'money' }, 'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' } },
    InitiateCheckout: {
      'custom_data.content_ids': { source: 'event.content_ids', transform: 'json' },
      'custom_data.value': { source: 'event.value', transform: 'money' },
      'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    AddPaymentInfo: { 'custom_data.value': { source: 'event.value', transform: 'money' }, 'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' } },
    AddShippingInfo: { 'custom_data.value': { source: 'event.value', transform: 'money' }, 'custom_data.currency': { source: 'event.currency', defaultValue: 'BDT' } },
    Purchase: {
      'custom_data.value': { source: 'order.value', transform: 'money' },
      'custom_data.currency': { source: 'order.currency', defaultValue: 'BDT' },
      'custom_data.content_ids': { source: 'order.items', transform: 'ids' },
      'custom_data.contents': { source: 'order.items', transform: 'contents' },
    },
    Lead: {},
    CompleteRegistration: {},
    Login: {},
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
    PageView: {},
    ViewContent: {
      'properties.content_ids': { source: 'event.content_ids', transform: 'json' },
      'properties.content_name': { source: 'event.content_name' },
      'properties.content_type': { source: 'event.content_type' },
      'properties.value': { source: 'event.value', transform: 'money' },
      'properties.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    Search: { 'properties.search_string': { source: 'event.search_string' } },
    AddToCart: {
      'properties.content_ids': { source: 'event.content_ids', transform: 'json' },
      'properties.content_type': { source: 'event.content_type' },
      'properties.value': { source: 'event.value', transform: 'money' },
      'properties.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    RemoveFromCart: {
      'properties.content_ids': { source: 'event.content_ids', transform: 'json' },
      'properties.content_type': { source: 'event.content_type' },
      'properties.value': { source: 'event.value', transform: 'money' },
      'properties.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    ViewCart: { 'properties.value': { source: 'event.value', transform: 'money' }, 'properties.currency': { source: 'event.currency', defaultValue: 'BDT' } },
    InitiateCheckout: {
      'properties.content_ids': { source: 'event.content_ids', transform: 'json' },
      'properties.value': { source: 'event.value', transform: 'money' },
      'properties.currency': { source: 'event.currency', defaultValue: 'BDT' },
    },
    AddPaymentInfo: { 'properties.value': { source: 'event.value', transform: 'money' }, 'properties.currency': { source: 'event.currency', defaultValue: 'BDT' } },
    AddShippingInfo: { 'properties.value': { source: 'event.value', transform: 'money' }, 'properties.currency': { source: 'event.currency', defaultValue: 'BDT' } },
    Purchase: {
      'properties.value': { source: 'order.value', transform: 'money' },
      'properties.currency': { source: 'order.currency', defaultValue: 'BDT' },
      'properties.contents': { source: 'order.items', transform: 'contents' },
    },
    Lead: {},
    CompleteRegistration: {},
    Login: {},
  },
};

export const ALLOWED_MAPPING_SOURCES = new Set([
  'event.event_id', 'event.event_name', 'event.event_time', 'event.page_url', 'event.referrer', 'event.search_string',
  'event.value', 'event.currency', 'event.content_ids', 'event.content_name', 'event.content_type',
  'event.client_ip_address', 'event.client_user_agent',
  'customer.email', 'customer.phone', 'order.id', 'order.code', 'order.value',
  'order.currency', 'order.items', 'site.name',
]);
export const ALLOWED_TRANSFORMS = new Set(['identity', 'trim', 'lowercase', 'uppercase', 'sha256', 'number', 'money', 'json', 'ids', 'contents']);
export const LOCKED_FIELDS: Record<TrackingPlatform, string[]> = {
  meta: ['event_name', 'event_time', 'event_id', 'action_source'],
  google: ['client_id', 'events'],
  tiktok: ['event', 'event_time', 'event_id'],
};
export const MAX_ATTEMPTS = 8;
export const MAX_CONCURRENT_DELIVERIES = 10;
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
export const LEASE_MS = 2 * 60_000;

/**
 * Legacy stored mappings (written before the contract-shape fix) put Meta
 * commerce fields at event level and TikTok fields at event level. Normalize
 * those keys into their contract containers so persisted settings upgrade
 * transparently instead of silently producing malformed provider events:
 *  - meta: value/currency/content_ids/contents/search_string/content_*
 *    → custom_data.*
 *  - tiktok: the same bare keys → properties.*; a `context.` prefix is
 *    stripped (Events API 2.0 uses top-level user/page, not context).
 */
const META_CUSTOM_DATA_KEYS = new Set(['value', 'currency', 'content_ids', 'content_type', 'content_name', 'contents', 'search_string', 'quantity']);
const TIKTOK_PROPERTIES_KEYS = new Set(['value', 'currency', 'content_ids', 'content_type', 'content_name', 'contents', 'search_string', 'description', 'quantity']);

export function normalizeLegacyTrackingMapping(value: TrackingDataMapping): TrackingDataMapping {
  const output: TrackingDataMapping = {};
  for (const [platform, events] of Object.entries(value)) {
    const normalizedEvents: Record<string, Record<string, TrackingFieldMapping>> = {};
    for (const [eventName, fields] of Object.entries(events ?? {})) {
      const normalizedFields: Record<string, TrackingFieldMapping> = {};
      for (const [field, config] of Object.entries(fields ?? {})) {
        let key = field;
        if (platform === 'meta' && META_CUSTOM_DATA_KEYS.has(key)) key = `custom_data.${key}`;
        else if (platform === 'tiktok' && TIKTOK_PROPERTIES_KEYS.has(key)) key = `properties.${key}`;
        else if (platform === 'tiktok' && key.startsWith('context.')) key = key.slice('context.'.length);
        normalizedFields[key] = config;
      }
      normalizedEvents[eventName] = normalizedFields;
    }
    output[platform as TrackingPlatform] = normalizedEvents;
  }
  return output;
}

export function validateTrackingDataMapping(value: unknown): TrackingDataMapping {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Tracking mapping must be an object.');
  const input = normalizeLegacyTrackingMapping(value as TrackingDataMapping);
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
  return input;
}
