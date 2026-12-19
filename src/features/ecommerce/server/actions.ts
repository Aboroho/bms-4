'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  createEcommerceSiteSchema,
  ecommerceAttributionCorrectionSchema,
  ecommerceDeliveryRatesPreviewSchema,
  ecommercePaymentSettingsSchema,
  ecommerceSiteIdSchema,
  ecommerceTrackingPreviewSchema,
  ecommerceTrackingSettingsSchema,
  ecommerceTrackingTestSchema,
  issueEcommerceCredentialSchema,
  siteCredentialIdSchema,
  updateEcommerceProductsSchema,
  updateEcommerceSiteSchema,
  updateEcommerceStoresSchema,
} from '@/features/ecommerce/schemas/ecommerce.schema';
import { correctEcommerceOrderSiteAttribution, createEcommerceSite, updateEcommerceProducts, updateEcommerceSite, updateEcommerceStores } from '@/features/ecommerce/application/commands/site-admin';
import { issueEcommerceCredential, issueEcommerceFeedToken, revokeEcommerceCredential } from '@/features/ecommerce/application/commands/site-credentials';
import { previewEcommerceDeliveryRates } from '@/features/ecommerce/application/queries/public-offers';
import { retryEcommerceTracking } from '@/features/ecommerce/application/commands/site-tracking';
import { issueEcommercePublicTrackingToken } from '@/features/ecommerce/application/queries/analytics';
import { testEcommerceBkashCredentials, updateEcommercePaymentSettings } from '@/features/ecommerce/application/payments';
import {
  previewEcommerceTrackingMapping,
  retryEcommerceTrackingEvent,
  testEcommerceTrackingProvider,
  updateEcommerceTrackingSettings,
} from '@/features/ecommerce/application/event-tracking';

const refreshSite = (siteId?: string) => {
  revalidatePath('/ecommerce');
  if (siteId) revalidatePath(`/ecommerce/${siteId}`);
};

export const createEcommerceSiteAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: createEcommerceSiteSchema, module: 'ecommerce', action: 'SITE_CREATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const site = await createEcommerceSite(user, input);
    refreshSite(site.id);
    return site;
  },
);

export const updateEcommerceSiteAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: updateEcommerceSiteSchema, module: 'ecommerce', action: 'SITE_CONFIG_UPDATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await updateEcommerceSite(user, input);
    refreshSite(input.siteId);
    return result;
  },
);

export const previewEcommerceDeliveryRatesAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceDeliveryRatesPreviewSchema, module: 'ecommerce', action: 'DELIVERY_RATES_PREVIEW', entityType: 'EcommerceSite' },
  async ({ input, user }) => previewEcommerceDeliveryRates(user, input),
);

export const updateEcommerceStoresAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: updateEcommerceStoresSchema, module: 'ecommerce', action: 'SITE_STORES_UPDATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await updateEcommerceStores(user, input.siteId, input.stores);
    refreshSite(input.siteId);
    return result;
  },
);

export const updateEcommerceProductsAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: updateEcommerceProductsSchema, module: 'ecommerce', action: 'SITE_CATALOG_UPDATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await updateEcommerceProducts(user, input.siteId, input.products);
    refreshSite(input.siteId);
    return result;
  },
);

export const issueEcommerceCredentialAction = guardedAction(
  { permissions: ['ecommerce.keys.manage'], schema: issueEcommerceCredentialSchema, module: 'ecommerce', action: 'CREDENTIAL_CREATE', entityType: 'EcommerceApiCredential' },
  async ({ input, user }) => {
    const result = await issueEcommerceCredential(user, input);
    refreshSite(input.siteId);
    return result;
  },
);

export const issueEcommerceFeedTokenAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceSiteIdSchema, module: 'ecommerce', action: 'FEED_TOKEN_ROTATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await issueEcommerceFeedToken(user, input.siteId);
    refreshSite(input.siteId);
    return result;
  },
);

export const issueEcommercePublicTrackingTokenAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceSiteIdSchema, module: 'ecommerce', action: 'PUBLIC_TRACKING_TOKEN_ROTATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await issueEcommercePublicTrackingToken(user, input.siteId);
    refreshSite(input.siteId);
    revalidatePath(`/ecommerce/${input.siteId}/tracking`);
    return result;
  },
);

export const updateEcommercePaymentSettingsAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommercePaymentSettingsSchema, module: 'ecommerce', action: 'PAYMENT_SETTINGS_UPDATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await updateEcommercePaymentSettings(user, input);
    refreshSite(input.siteId);
    revalidatePath(`/ecommerce/${input.siteId}/payments`);
    revalidatePath(`/ecommerce/${input.siteId}/config`);
    return result;
  },
);

export const testEcommerceBkashCredentialsAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceSiteIdSchema, module: 'ecommerce', action: 'BKASH_CREDENTIALS_TEST', entityType: 'EcommerceSite' },
  async ({ input, user }) => testEcommerceBkashCredentials(user, input.siteId),
);

export const correctEcommerceOrderSiteAttributionAction = guardedAction(
  { permissions: ['ecommerce.attribution.correct'], schema: ecommerceAttributionCorrectionSchema, module: 'ecommerce', action: 'ORDER_SITE_ATTRIBUTION_CORRECT', entityType: 'EcommerceOrder' },
  async ({ input, user }) => {
    const result = await correctEcommerceOrderSiteAttribution(user, input);
    refreshSite(result.fromSiteId);
    refreshSite(result.toSiteId);
    revalidatePath('/ecommerce/attribution');
    return result;
  },
);

export const revokeEcommerceCredentialAction = guardedAction(
  { permissions: ['ecommerce.keys.manage'], schema: siteCredentialIdSchema, module: 'ecommerce', action: 'CREDENTIAL_REVOKE', entityType: 'EcommerceApiCredential' },
  async ({ input, user }) => {
    const result = await revokeEcommerceCredential(user, input.siteId, input.credentialId);
    refreshSite(input.siteId);
    return result;
  },
);

export const retryEcommerceTrackingAction = guardedAction(
  { permissions: ['ecommerce.tracking.retry'], schema: ecommerceSiteIdSchema.extend({ logId: siteCredentialIdSchema.shape.credentialId }), module: 'ecommerce', action: 'TRACKING_RETRY', entityType: 'EcommerceTrackingLog' },
  async ({ input, user }) => {
    const result = await retryEcommerceTracking(user, input.siteId, input.logId);
    refreshSite(input.siteId);
    return result;
  },
);

export const updateEcommerceTrackingSettingsAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceTrackingSettingsSchema, module: 'ecommerce', action: 'TRACKING_SETTINGS_UPDATE', entityType: 'EcommerceSite' },
  async ({ input, user }) => {
    const result = await updateEcommerceTrackingSettings(user, input);
    refreshSite(input.siteId);
    revalidatePath(`/ecommerce/${input.siteId}/tracking`);
    return result;
  },
);

export const previewEcommerceTrackingMappingAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceTrackingPreviewSchema, module: 'ecommerce', action: 'TRACKING_MAPPING_PREVIEW', entityType: 'EcommerceSite' },
  async ({ input, user }) => previewEcommerceTrackingMapping(user, input),
);

export const testEcommerceTrackingProviderAction = guardedAction(
  { permissions: ['ecommerce.manage'], schema: ecommerceTrackingTestSchema, module: 'ecommerce', action: 'TRACKING_TEST_SEND', entityType: 'EcommerceSite' },
  async ({ input, user }) => testEcommerceTrackingProvider(user, input),
);

export const retryEcommerceTrackingEventAction = guardedAction(
  { permissions: ['ecommerce.tracking.retry'], schema: ecommerceSiteIdSchema.extend({ eventRecordId: siteCredentialIdSchema.shape.credentialId }), module: 'ecommerce', action: 'TRACKING_EVENT_RETRY', entityType: 'EcommerceTrackingEvent' },
  async ({ input, user }) => {
    const result = await retryEcommerceTrackingEvent(user, input.siteId, input.eventRecordId);
    refreshSite(input.siteId);
    revalidatePath(`/ecommerce/${input.siteId}/tracking`);
    return result;
  },
);
