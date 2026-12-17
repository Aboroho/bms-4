'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  createEcommerceSiteSchema,
  issueEcommerceCredentialSchema,
  siteCredentialIdSchema,
  updateEcommerceProductsSchema,
  updateEcommerceSiteSchema,
  updateEcommerceStoresSchema,
} from '@/features/ecommerce/schemas';
import {
  createEcommerceSite,
  issueEcommerceCredential,
  retryEcommerceTracking,
  revokeEcommerceCredential,
  updateEcommerceProducts,
  updateEcommerceSite,
  updateEcommerceStores,
} from '@/features/ecommerce/service';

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

export const revokeEcommerceCredentialAction = guardedAction(
  { permissions: ['ecommerce.keys.manage'], schema: siteCredentialIdSchema, module: 'ecommerce', action: 'CREDENTIAL_REVOKE', entityType: 'EcommerceApiCredential' },
  async ({ input, user }) => {
    const result = await revokeEcommerceCredential(user, input.siteId, input.credentialId);
    refreshSite(input.siteId);
    return result;
  },
);

export const retryEcommerceTrackingAction = guardedAction(
  { permissions: ['ecommerce.tracking.retry'], schema: siteCredentialIdSchema.extend({ logId: siteCredentialIdSchema.shape.credentialId }), module: 'ecommerce', action: 'TRACKING_RETRY', entityType: 'EcommerceTrackingLog' },
  async ({ input, user }) => {
    const result = await retryEcommerceTracking(user, input.siteId, input.logId);
    refreshSite(input.siteId);
    return result;
  },
);
