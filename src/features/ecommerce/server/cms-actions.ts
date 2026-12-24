'use server';

import { revalidatePath } from 'next/cache';

import {
  ecommerceBannerDeleteSchema,
  ecommerceBannerStateSchema,
  ecommerceBannerUpsertSchema,
  ecommercePageDeleteSchema,
  ecommercePagePublishSchema,
  ecommercePageUpsertSchema,
  ecommerceReviewModerationSchema,
  ecommerceStorePaymentSettingsSchema,
} from '@/features/ecommerce/schemas/ecommerce.schema';
import {
  deleteEcommerceBanner,
  deleteEcommercePage,
  deleteEcommerceReview,
  moderateEcommerceReview,
  setEcommerceBannerActive,
  setEcommercePagePublished,
  upsertEcommerceBanner,
  upsertEcommercePage,
} from '@/features/ecommerce/application/commands/cms-content';
import { testStoreSslcommerzCredentials, updateStorePaymentSettings } from '@/features/ecommerce/application/store-payments';
import { testStoreBkashCredentials } from '@/features/ecommerce/application/store-payments';
import { storeAction, globalAction } from '@/lib/action-guard';
import { z } from 'zod';

/**
 * Dedicated Ecommerce CMS server actions (§2, §8, §9, §5, §10).
 *
 * Site-scoped actions run under the existing ecommerce.* GLOBAL permissions and
 * every command re-scopes its writes by siteId (IDOR guard). Store-scoped
 * payment settings use the store.payments.manage STORE permission through
 * storeAction, so a forged body can never widen store access.
 */

const refreshCms = (siteId?: string) => {
  if (siteId) {
    revalidatePath(`/cms/${siteId}`);
    revalidatePath(`/cms/${siteId}/content`);
    revalidatePath(`/cms/${siteId}/reviews`);
    revalidatePath(`/cms/${siteId}/payments`);
    revalidatePath(`/ecommerce/${siteId}`);
  }
};

// ------------------------------------------------------------- pages (§8)

export const upsertEcommercePageAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommercePageUpsertSchema, module: 'ecommerce', action: 'CMS_PAGE_UPSERT', entityType: 'EcommercePage' },
  async ({ input, user }) => {
    const page = await upsertEcommercePage(user, input);
    refreshCms(input.siteId);
    return { id: page.id, slug: page.slug, isPublished: page.isPublished };
  },
);

export const setEcommercePagePublishedAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommercePagePublishSchema, module: 'ecommerce', action: 'CMS_PAGE_PUBLISH', entityType: 'EcommercePage' },
  async ({ input, user }) => {
    await setEcommercePagePublished(user, input.siteId, input.pageId, input.isPublished);
    refreshCms(input.siteId);
    return { updated: true };
  },
);

export const deleteEcommercePageAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommercePageDeleteSchema, module: 'ecommerce', action: 'CMS_PAGE_DELETE', entityType: 'EcommercePage' },
  async ({ input, user }) => {
    const result = await deleteEcommercePage(user, input.siteId, input.pageId);
    refreshCms(input.siteId);
    return result;
  },
);

// ----------------------------------------------------------- banners (§9)

export const upsertEcommerceBannerAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommerceBannerUpsertSchema, module: 'ecommerce', action: 'CMS_BANNER_UPSERT', entityType: 'EcommerceBanner' },
  async ({ input, user }) => {
    const banner = await upsertEcommerceBanner(user, input);
    refreshCms(input.siteId);
    return { id: banner.id };
  },
);

export const setEcommerceBannerActiveAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommerceBannerStateSchema, module: 'ecommerce', action: 'CMS_BANNER_STATE', entityType: 'EcommerceBanner' },
  async ({ input, user }) => {
    await setEcommerceBannerActive(user, input.siteId, input.bannerId, input.isActive);
    refreshCms(input.siteId);
    return { updated: true };
  },
);

export const deleteEcommerceBannerAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommerceBannerDeleteSchema, module: 'ecommerce', action: 'CMS_BANNER_DELETE', entityType: 'EcommerceBanner' },
  async ({ input, user }) => {
    const result = await deleteEcommerceBanner(user, input.siteId, input.bannerId);
    refreshCms(input.siteId);
    return result;
  },
);

// ---------------------------------------------------- review moderation (§5)

export const moderateEcommerceReviewAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommerceReviewModerationSchema, module: 'ecommerce', action: 'CMS_REVIEW_MODERATE', entityType: 'EcommerceProductReview' },
  async ({ input, user }) => {
    await moderateEcommerceReview(user, input.siteId, input.reviewId, { status: input.status, rejectionReason: input.rejectionReason });
    refreshCms(input.siteId);
    return { moderated: true };
  },
);

export const deleteEcommerceReviewAction = globalAction({ permissions: ['ecommerce.manage'], schema: ecommerceReviewModerationSchema.pick({ siteId: true, reviewId: true }), module: 'ecommerce', action: 'CMS_REVIEW_DELETE', entityType: 'EcommerceProductReview' },
  async ({ input, user }) => {
    const result = await deleteEcommerceReview(user, input.siteId, input.reviewId);
    refreshCms(input.siteId);
    return result;
  },
);

// -------------------------------------------- store-scoped payments (§10)

export const updateStorePaymentSettingsAction = storeAction({
  permissions: ['store.payments.manage'],
  schema: ecommerceStorePaymentSettingsSchema,
  module: 'ecommerce',
  action: 'STORE_PAYMENT_SETTINGS_UPDATE',
  entityType: 'Store',
  targetStoreFromInput: (input) => input.storeId,
},
  async ({ input, user }) => {
    const settings = await updateStorePaymentSettings(user, input);
    revalidatePath(`/ecommerce/site/store-payments/${input.storeId}`);
    revalidatePath('/cms');
    return settings;
  },
);

export const testStoreBkashCredentialsAction = storeAction({
  permissions: ['store.payments.manage'],
  schema: z.object({ storeId: z.string().min(1) }).strict(),
  module: 'ecommerce',
  action: 'STORE_BKASH_CREDENTIALS_TEST',
  entityType: 'Store',
  targetStoreFromInput: (input) => input.storeId,
},
  async ({ input, user }) => testStoreBkashCredentials(user, input.storeId),
);

export const testStoreSslcommerzCredentialsAction = storeAction({
  permissions: ['store.payments.manage'],
  schema: z.object({ storeId: z.string().min(1) }).strict(),
  module: 'ecommerce',
  action: 'STORE_SSLCOMMERZ_CREDENTIALS_TEST',
  entityType: 'Store',
  targetStoreFromInput: (input) => input.storeId,
},
  async ({ input, user }) => testStoreSslcommerzCredentials(user, input.storeId),
);
