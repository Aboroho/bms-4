import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { recordActivity } from '@/lib/activity';
import { encryptEcommerceSecret } from '@/features/ecommerce/infrastructure/credentials';
import { assertHttpsPublicWebhookUrl } from '@/features/ecommerce/infrastructure/webhook-security';
import type { CreateEcommerceSiteInput, UpdateEcommerceSiteInput } from '@/features/ecommerce/schemas/ecommerce.schema';
import { assertPermission } from '../queries/site-admin-queries';

export async function createEcommerceSite(user: SessionUser, input: CreateEcommerceSiteInput) {
  assertPermission(user, 'ecommerce.manage');
  try {
    return await prisma.ecommerceSite.create({
      data: {
        name: input.name,
        slug: input.slug,
        publicBaseUrl: input.publicBaseUrl ?? null,
        configuration: {
          create: {
            shippingRules: { districtCharges: {} } as Prisma.InputJsonObject,
          },
        },
      },
      select: { id: true, name: true, slug: true },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError('An Ecommerce site already uses that slug.');
    throw error;
  }
}

export async function updateEcommerceSite(user: SessionUser, input: UpdateEcommerceSiteInput) {
  assertPermission(user, 'ecommerce.manage');
  const result = await withTransaction(async (tx) => {
    const existing = await tx.ecommerceSite.findUnique({
      where: { id: input.siteId },
      include: { configuration: true, stores: { select: { storeId: true, store: { select: { isActive: true } } } } },
    });
    if (!existing) throw new NotFoundError('Ecommerce site');
    const nextPublicBaseUrl = input.publicBaseUrl === undefined ? existing.publicBaseUrl : input.publicBaseUrl;
    const nextFeedEnabled = input.metaFeedEnabled ?? existing.configuration?.metaFeedEnabled ?? false;
    if (nextFeedEnabled && !nextPublicBaseUrl) throw new ValidationError('Set the public HTTPS storefront URL before enabling the Meta feed.', { publicBaseUrl: ['Required for product links'] });
    if (input.orderStoreId && !existing.stores.some((binding) => binding.storeId === input.orderStoreId && binding.store.isActive)) {
      throw new ValidationError('The order-creation store must be actively associated with this site.', { orderStoreId: ['Choose an associated active store'] });
    }
    if (input.trackingWebhookUrl) {
      try { assertHttpsPublicWebhookUrl(input.trackingWebhookUrl); }
      catch { throw new ValidationError('Tracking webhooks must use a public HTTPS URL on port 443.'); }
    }

    const siteData: Prisma.EcommerceSiteUpdateInput = {};
    if (input.name !== undefined) siteData.name = input.name;
    if (input.publicBaseUrl !== undefined) siteData.publicBaseUrl = input.publicBaseUrl;
    if (input.isActive !== undefined) siteData.isActive = input.isActive;
    if (Object.keys(siteData).length) await tx.ecommerceSite.update({ where: { id: input.siteId }, data: siteData });

    const configData: Prisma.EcommerceSiteConfigUncheckedUpdateInput = {};
    const createData: Prisma.EcommerceSiteConfigUncheckedCreateInput = {
      siteId: input.siteId,
      shippingRules: { districtCharges: {} } as Prisma.InputJsonObject,
    };
    if (input.orderStoreId !== undefined) { configData.orderStoreId = input.orderStoreId; createData.orderStoreId = input.orderStoreId; }
    if (input.allowLowStockOrders !== undefined) { configData.allowLowStockOrders = input.allowLowStockOrders; createData.allowLowStockOrders = input.allowLowStockOrders; }
    if (input.currency !== undefined) { configData.currency = input.currency; createData.currency = input.currency; }
    if (input.codEnabled !== undefined) { configData.codEnabled = input.codEnabled; createData.codEnabled = input.codEnabled; }
    if (input.guestCheckoutEnabled !== undefined) { configData.guestCheckoutEnabled = input.guestCheckoutEnabled; createData.guestCheckoutEnabled = input.guestCheckoutEnabled; }
    if (input.defaultDeliveryCharge !== undefined) { configData.defaultDeliveryCharge = input.defaultDeliveryCharge; createData.defaultDeliveryCharge = input.defaultDeliveryCharge; }
    if (input.freeShippingThreshold !== undefined) { configData.freeShippingThreshold = input.freeShippingThreshold; createData.freeShippingThreshold = input.freeShippingThreshold; }
    if (input.shippingRules !== undefined) {
      const shippingRules = JSON.parse(JSON.stringify(input.shippingRules)) as Prisma.InputJsonValue;
      configData.shippingRules = shippingRules;
      createData.shippingRules = shippingRules;
    }
    if (input.catalogMode !== undefined) { configData.catalogMode = input.catalogMode; createData.catalogMode = input.catalogMode; }
    if (input.metaFeedEnabled !== undefined) { configData.metaFeedEnabled = input.metaFeedEnabled; createData.metaFeedEnabled = input.metaFeedEnabled; }
    if (input.metaFeedTitle !== undefined) { configData.metaFeedTitle = input.metaFeedTitle; createData.metaFeedTitle = input.metaFeedTitle; }
    if (input.metaFeedDescription !== undefined) { configData.metaFeedDescription = input.metaFeedDescription; createData.metaFeedDescription = input.metaFeedDescription; }
    if (input.trackingWebhookUrl !== undefined) { configData.trackingWebhookUrl = input.trackingWebhookUrl || null; createData.trackingWebhookUrl = input.trackingWebhookUrl || null; }
    if (input.trackingWebhookSecret !== undefined) {
      const encrypted = input.trackingWebhookSecret ? encryptEcommerceSecret(input.trackingWebhookSecret) : null;
      configData.trackingWebhookSecret = encrypted;
      createData.trackingWebhookSecret = encrypted;
    }

    await tx.ecommerceSiteConfig.upsert({ where: { siteId: input.siteId }, create: createData, update: configData });
    const beforeDelivery = {
      defaultDeliveryCharge: String(existing.configuration?.defaultDeliveryCharge ?? '0.00'),
      freeShippingThreshold: existing.configuration?.freeShippingThreshold === null || existing.configuration?.freeShippingThreshold === undefined ? null : String(existing.configuration.freeShippingThreshold),
      shippingRules: existing.configuration?.shippingRules ?? { districtCharges: {} },
    };
    const afterDelivery = {
      defaultDeliveryCharge: input.defaultDeliveryCharge === undefined ? beforeDelivery.defaultDeliveryCharge : input.defaultDeliveryCharge,
      freeShippingThreshold: input.freeShippingThreshold === undefined ? beforeDelivery.freeShippingThreshold : input.freeShippingThreshold,
      shippingRules: input.shippingRules === undefined ? beforeDelivery.shippingRules : JSON.parse(JSON.stringify(input.shippingRules)),
    };
    if (JSON.stringify(beforeDelivery) !== JSON.stringify(afterDelivery)) {
      await recordActivity(tx, user, {
        module: 'ecommerce', action: 'DELIVERY_RULES_UPDATE', entityType: 'EcommerceSite', entityId: input.siteId,
        beforeData: beforeDelivery,
        afterData: afterDelivery,
        reason: 'Site-specific district delivery rules are server-calculated for future checkouts; existing orders are unchanged.',
      });
    }
    if (input.orderStoreId !== undefined && input.orderStoreId !== (existing.configuration?.orderStoreId ?? null)) {
      await recordActivity(tx, user, {
        module: 'ecommerce', action: 'ORDER_STORE_POLICY_UPDATE', entityType: 'EcommerceSite', entityId: input.siteId,
        beforeData: { orderStoreId: existing.configuration?.orderStoreId ?? null },
        afterData: { orderStoreId: input.orderStoreId },
        reason: 'Order-creation store changes apply to future orders only.',
      });
    }
    if (input.allowLowStockOrders !== undefined && input.allowLowStockOrders !== (existing.configuration?.allowLowStockOrders ?? true)) {
      await recordActivity(tx, user, {
        module: 'ecommerce', action: 'LOW_STOCK_ORDER_POLICY_UPDATE', entityType: 'EcommerceSite', entityId: input.siteId,
        beforeData: { allowLowStockOrders: existing.configuration?.allowLowStockOrders ?? true },
        afterData: { allowLowStockOrders: input.allowLowStockOrders },
        reason: 'Low-aggregate-stock policy changes apply to future orders only.',
      });
    }
    return { siteId: input.siteId, updated: true };
  });
  await invalidateCacheDomainsAfterCommit([CACHE_DOMAINS.ecommercePublicCatalogue, CACHE_DOMAINS.ecommercePublicConfig]);
  return result;
}

export async function correctEcommerceOrderSiteAttribution(
  user: SessionUser,
  input: { orderId: string; targetSiteId: string; reason: string },
) {
  assertPermission(user, 'ecommerce.attribution.correct');
  const result = await withTransaction(async (tx) => {
    const ecommerceOrder = await tx.ecommerceOrder.findUnique({
      where: { orderId: input.orderId },
      select: {
        id: true,
        siteId: true,
        orderId: true,
        customerAccountId: true,
        externalOrderId: true,
        site: { select: { name: true } },
        order: { select: { code: true } },
      },
    });
    if (!ecommerceOrder) throw new NotFoundError('Ecommerce order attribution');
    if (ecommerceOrder.siteId === input.targetSiteId) throw new ValidationError('The order is already attributed to this site.');

    const targetSite = await tx.ecommerceSite.findUnique({ where: { id: input.targetSiteId }, select: { id: true, name: true } });
    if (!targetSite) throw new NotFoundError('Target Ecommerce site');

    const [paymentCount, webhookCount, eventCount] = await Promise.all([
      tx.ecommercePayment.count({ where: { siteId: ecommerceOrder.siteId, orderId: ecommerceOrder.orderId } }),
      tx.ecommerceTrackingLog.count({ where: { siteId: ecommerceOrder.siteId, orderId: ecommerceOrder.orderId } }),
      tx.ecommerceTrackingEvent.count({ where: { siteId: ecommerceOrder.siteId, orderId: ecommerceOrder.orderId } }),
    ]);
    if (paymentCount || webhookCount || eventCount) {
      throw new ConflictError('Attribution cannot be changed after a payment attempt or tracking delivery has been recorded.');
    }

    let targetCustomerAccountId: string | null = null;
    if (ecommerceOrder.customerAccountId) {
      const sourceAccount = await tx.ecommerceCustomerAccount.findUnique({ where: { id: ecommerceOrder.customerAccountId }, select: { customerId: true } });
      if (!sourceAccount) throw new ConflictError('The source site customer association is missing; attribution was not changed.');
      const targetAccount = await tx.ecommerceCustomerAccount.findUnique({
        where: { siteId_customerId: { siteId: targetSite.id, customerId: sourceAccount.customerId } },
        select: { id: true },
      });
      if (!targetAccount) {
        throw new ConflictError('The same canonical customer must already have an account association with the target site. Phone-number matches are never used to merge customers.');
      }
      targetCustomerAccountId = targetAccount.id;
    }

    if (ecommerceOrder.externalOrderId) {
      const collision = await tx.ecommerceOrder.findFirst({
        where: { siteId: targetSite.id, externalOrderId: ecommerceOrder.externalOrderId, orderId: { not: ecommerceOrder.orderId } },
        select: { id: true },
      });
      if (collision) throw new ConflictError('The target site already has an order with this external order reference.');
    }

    const idempotency = await tx.ecommerceIdempotencyRecord.findUnique({ where: { orderId: ecommerceOrder.orderId } });
    if (idempotency) {
      const collision = await tx.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: targetSite.id, key: idempotency.key } }, select: { orderId: true } });
      if (collision && collision.orderId !== ecommerceOrder.orderId) throw new ConflictError('The target site already uses this idempotency key.');
      await tx.ecommerceIdempotencyRecord.update({
        where: { orderId: ecommerceOrder.orderId },
        data: { site: { connect: { id: targetSite.id } } },
      });
    }

    await tx.ecommerceOrder.update({
      where: { orderId: ecommerceOrder.orderId },
      data: {
        site: { connect: { id: targetSite.id } },
        customerAccount: targetCustomerAccountId ? { connect: { id: targetCustomerAccountId } } : { disconnect: true },
      },
    });
    await recordActivity(tx, user, {
      module: 'ecommerce',
      action: 'ORDER_SITE_ATTRIBUTION_CORRECT',
      entityType: 'EcommerceOrder',
      entityId: ecommerceOrder.id,
      entityRef: ecommerceOrder.order.code,
      reason: input.reason.trim(),
      beforeData: { siteId: ecommerceOrder.siteId, siteName: ecommerceOrder.site.name, customerAccountId: ecommerceOrder.customerAccountId },
      afterData: { siteId: targetSite.id, siteName: targetSite.name, customerAccountId: targetCustomerAccountId },
    });
    return { orderId: ecommerceOrder.orderId, orderCode: ecommerceOrder.order.code, fromSiteId: ecommerceOrder.siteId, toSiteId: targetSite.id, corrected: true };
  });
  return result;
}

export async function updateEcommerceStores(user: SessionUser, siteId: string, stores: Array<{ storeId: string }>) {
  assertPermission(user, 'ecommerce.manage');
  const ids = stores.map((entry) => entry.storeId);
  const existingStores = await prisma.store.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true } });
  if (existingStores.length !== ids.length) throw new ValidationError('One or more selected stores are missing or inactive.');
  const result = await withTransaction(async (tx) => {
    const site = await tx.ecommerceSite.findUnique({
      where: { id: siteId },
      include: { configuration: true, stores: { select: { storeId: true } } },
    });
    if (!site) throw new NotFoundError('Ecommerce site');
    if (site.configuration?.orderStoreId && !ids.includes(site.configuration.orderStoreId)) {
      throw new ValidationError('Choose a different order-creation store before removing the current one.', {
        stores: ['The configured order-creation store must remain associated'],
      });
    }
    const beforeStoreIds = site.stores.map((entry) => entry.storeId).sort();
    const afterStoreIds = [...ids].sort();
    await tx.ecommerceSiteStore.deleteMany({ where: { siteId, ...(ids.length ? { storeId: { notIn: ids } } : {}) } });
    for (const entry of stores) {
      await tx.ecommerceSiteStore.upsert({
        where: { siteId_storeId: { siteId, storeId: entry.storeId } },
        create: { siteId, storeId: entry.storeId },
        update: {},
      });
    }
    if (JSON.stringify(beforeStoreIds) !== JSON.stringify(afterStoreIds)) {
      await recordActivity(tx, user, {
        module: 'ecommerce', action: 'AVAILABILITY_STORES_UPDATE', entityType: 'EcommerceSite', entityId: siteId,
        beforeData: { availabilityStoreIds: beforeStoreIds },
        afterData: { availabilityStoreIds: afterStoreIds },
        reason: 'Availability store changes affect future inventory aggregation and orders only; existing orders are unchanged.',
      });
    }
    return { siteId, stores: stores.length };
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicConfig);
  return result;
}

export async function updateEcommerceProducts(user: SessionUser, siteId: string, products: Array<{ productId: string; isPublished: boolean }>) {
  assertPermission(user, 'ecommerce.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const ids = products.map((entry) => entry.productId);
  const found = await prisma.product.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: { id: true } });
  if (found.length !== ids.length) throw new ValidationError('One or more products are missing or inactive.');
  await withTransaction(async (tx) => {
    for (const entry of products) {
      await tx.ecommerceSiteProduct.upsert({
        where: { siteId_productId: { siteId, productId: entry.productId } },
        create: { siteId, ...entry },
        update: { isPublished: entry.isPublished },
      });
    }
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { siteId, products: products.length };
}
