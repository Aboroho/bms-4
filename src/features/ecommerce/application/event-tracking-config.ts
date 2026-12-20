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

export const ALLOWED_MAPPING_SOURCES = new Set([
  'event.event_id', 'event.event_name', 'event.event_time', 'event.page_url', 'event.referrer', 'event.search_string',
  'event.value', 'event.currency', 'customer.email', 'customer.phone', 'order.id', 'order.code', 'order.value',
  'order.currency', 'order.items', 'site.name',
]);
export const ALLOWED_TRANSFORMS = new Set(['identity', 'trim', 'lowercase', 'uppercase', 'sha256', 'number', 'money', 'json']);
export const LOCKED_FIELDS: Record<TrackingPlatform, string[]> = {
  meta: ['event_name', 'event_time', 'event_id', 'action_source'],
  google: ['client_id', 'events'],
  tiktok: ['event', 'event_time', 'event_id'],
};
export const MAX_ATTEMPTS = 8;
export const MAX_CONCURRENT_DELIVERIES = 10;
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
export const LEASE_MS = 2 * 60_000;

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
