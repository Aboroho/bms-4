import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { encryptEcommerceSecret, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import {
  ecommerceTrackingSettingsSchema,
  type EcommerceTrackingEventInput,
  type EcommerceTrackingSettingsInput,
} from '@/features/ecommerce/schemas/ecommerce.schema';

import { validateTrackingDataMapping, TrackingPlatform, TrackingEventName, TrackingDataMapping, DEFAULT_TRACKING_MAPPING, DEFAULT_TRACKING_TOGGLES } from './event-tracking-config';
import { buildTrackingPayload, safeConfigMapping, safeEventToggles } from './event-tracking-payload';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
export function readSettings(config: {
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

export function platformEnabled(settings: ReturnType<typeof readSettings>, platform: TrackingPlatform): boolean {
  if (platform === 'google') return settings.google.enabled && Boolean(settings.google.secret) && Boolean(settings.google.measurementId);
  if (platform === 'meta') return settings.meta.enabled && Boolean(settings.meta.secret) && Boolean(settings.meta.pixelId);
  return settings.tiktok.enabled && Boolean(settings.tiktok.secret) && Boolean(settings.tiktok.pixelId);
}

export function maskValue(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

export async function getEcommerceTrackingSettings(user: SessionUser, siteId: string) {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.tracking.view')) throw new ForbiddenError('You do not have permission to view Ecommerce tracking settings.');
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
  if (!user.isSuperAdmin && !can(user, 'ecommerce.manage')) throw new ForbiddenError('You do not have permission to manage Ecommerce tracking settings.');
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

export function parsePayload(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function previewEcommerceTrackingMapping(user: SessionUser, input: { siteId: string; platform: TrackingPlatform; eventName: TrackingEventName; mapping?: TrackingDataMapping }) {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.manage')) throw new ForbiddenError('You do not have permission to preview Ecommerce tracking mappings.');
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
