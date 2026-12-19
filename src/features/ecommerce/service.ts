import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma, type Tx } from '@/lib/db';
import { cacheAside, cacheKeys, CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { normalizePhone } from '@/lib/validation/phone';
import type { SessionUser } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';
import { canonicalDistrict, isKnownDistrict } from '@/lib/geo/bd-locations';
import { dec } from '@/lib/money';
import { buildAssociatedAvailabilityMap, findConfiguredOrderStore, isAggregateStockSufficient, storefrontOrderStatus } from '@/features/ecommerce/domain/policies/store.policy';
import { calculateEcommerceDeliveryCharge, parseEcommerceShippingRules, previewEcommerceDistrictDeliveryRates } from '@/features/ecommerce/domain/policies/delivery.policy';
import { priceOrder } from '@/features/orders/domain/pricing';
import { recordActivity } from '@/lib/activity';
import { createCustomer, updateCustomer } from '@/features/customers/service';
import type { CustomerInput } from '@/features/customers/schemas/customers.schema';
import { changeOrderStatus, createOrder, type EcommerceOrderCreateContext } from '@/features/orders/service';
import {
  createApiCredentialSecret,
  encryptEcommerceSecret,
  sha256,
  type EcommerceApiContext,
} from '@/features/ecommerce/infrastructure/credentials';
import { assertHttpsPublicWebhookUrl } from '@/features/ecommerce/infrastructure/webhook-security';
import type {
  CreateEcommerceSiteInput,
  EcommerceBkashCheckoutInput,
  EcommerceCartQuoteInput,
  EcommerceDeliveryRatesPreviewInput,
  EcommercePlaceOrderInput,
  EcommerceRegisterInput,
  UpdateEcommerceSiteInput,
} from '@/features/ecommerce/schemas/ecommerce.schema';

const CUSTOMER_SESSION_DAYS = 30;
const MAX_FEED_ITEMS = 5000;

type EcommerceStoreBinding = EcommerceApiContext['site']['stores'][number];
type EcommerceCustomerIdentity = {
  sessionId: string;
  accountId: string;
  siteId: string;
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
};

function assertPermission(user: SessionUser, permission: PermissionKey): void {
  if (!user.isAdministrator && !user.permissions.has(permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to perform this action.`);
  }
}

function apiActor(site: { id: string; name: string }, stores: string[], actorId?: string | null, actorName?: string): SessionUser {
  return {
    id: actorId ?? `ecommerce:${site.id}`.slice(0, 60),
    name: (actorName ?? `${site.name} Ecommerce API`).slice(0, 150),
    email: '',
    username: 'ecommerce-api',
    phone: null,
    image: null,
    roleId: 'ecommerce-api',
    roleName: 'Ecommerce API',
    isAdministrator: false,
    permissions: new Set<PermissionKey>(['orders.cancel', 'customers.create', 'customers.edit']),
    storeIds: stores,
    primaryStoreId: stores[0] ?? null,
    mustChangePassword: false,
    themePreference: null,
  };
}

function requireSiteConfig(context: EcommerceApiContext) {
  const config = context.site.configuration;
  if (!config) throw new ValidationError('This Ecommerce site has not been configured yet.');
  return config;
}

function inventoryStores(context: EcommerceApiContext): EcommerceStoreBinding[] {
  return context.site.stores.filter((entry) => entry.store.isActive);
}

function configuredOrderStore(context: EcommerceApiContext): EcommerceStoreBinding {
  const config = requireSiteConfig(context);
  if (!config.orderStoreId) {
    throw new ValidationError('An order-creation store must be configured before this storefront can accept orders.', {
      orderStoreId: ['Choose one associated order-creation store'],
    });
  }
  const binding = findConfiguredOrderStore(config.orderStoreId, inventoryStores(context));
  if (!binding) {
    throw new ValidationError('The configured order-creation store is no longer associated with this storefront.', {
      orderStoreId: ['Choose an active store associated with this site'],
    });
  }
  return binding;
}

function associatedStoreIds(context: EcommerceApiContext): string[] {
  return inventoryStores(context).map((entry) => entry.storeId);
}

type AvailabilityDb = Pick<Tx, 'inventoryBalance'>;

async function getAggregatedAvailability(db: AvailabilityDb, context: EcommerceApiContext, stockItemIds: string[]) {
  const ids = [...new Set(stockItemIds)];
  const stores = associatedStoreIds(context);
  const balances = ids.length && stores.length ? await db.inventoryBalance.findMany({
    where: { stockItemId: { in: ids }, bucket: 'AVAILABLE', storeId: { in: stores } },
    select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
  }) : [];
  return buildAssociatedAvailabilityMap(ids, stores, balances);
}

const publicOrderStatus = storefrontOrderStatus;

function productsForSiteWhere(context: EcommerceApiContext): Prisma.ProductWhereInput {
  const config = requireSiteConfig(context);
  const base: Prisma.ProductWhereInput = { status: 'ACTIVE' };
  if (config.catalogMode === 'SELECTED') {
    base.ecommerceSiteOverrides = { some: { siteId: context.siteId, isPublished: true } };
  } else {
    base.NOT = { ecommerceSiteOverrides: { some: { siteId: context.siteId, isPublished: false } } };
  }
  return base;
}

function shippingCharge(context: EcommerceApiContext, subtotal: string | number, district?: string | null): string {
  const config = requireSiteConfig(context);
  return calculateEcommerceDeliveryCharge({
    defaultDeliveryCharge: String(config.defaultDeliveryCharge ?? '0'),
    freeShippingThreshold: config.freeShippingThreshold === null || config.freeShippingThreshold === undefined
      ? null
      : String(config.freeShippingThreshold),
    shippingRules: config.shippingRules,
  }, subtotal, district);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
}

function requestDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function scopedOrderIdempotencyKey(siteId: string, clientKey: string): string {
  return `ec_${sha256(`${siteId}\0${clientKey}`).slice(0, 60)}`;
}

function publicOrderShape(order: {
  id: string;
  code: string;
  status: string;
  courierStatus: string;
  customerCollectable: Prisma.Decimal | string | number;
  deliveryCharge: Prisma.Decimal | string | number;
  createdAt: Date;
  ecommerceOrder?: { paymentMethod: string; paymentStatus: string } | null;
  lines: Array<{ id: string; productTitle: string; variantLabel: string | null; sku: string; quantity: number; unitPrice: Prisma.Decimal | string | number; lineTotal: Prisma.Decimal | string | number; status?: string }>;
  consignment?: { provider: string; trackingCode: string | null; trackingUrl: string | null } | null;
}) {
  return {
    id: order.id,
    code: order.code,
    status: publicOrderStatus(order.status),
    courierStatus: order.courierStatus,
    paymentMethod: order.ecommerceOrder?.paymentMethod ?? 'COD',
    paymentStatus: order.ecommerceOrder?.paymentStatus ?? 'UNPAID',
    customerCollectable: String(order.customerCollectable),
    deliveryCharge: String(order.deliveryCharge),
    createdAt: order.createdAt.toISOString(),
    items: order.lines.map((line) => ({
      id: line.id,
      title: line.productTitle,
      variant: line.variantLabel,
      sku: line.sku,
      quantity: line.quantity,
      unitPrice: String(line.unitPrice),
      lineTotal: String(line.lineTotal),
      ...(line.status ? { status: publicOrderStatus(line.status) } : {}),
    })),
    ...(order.consignment ? { tracking: { provider: order.consignment.provider, trackingCode: order.consignment.trackingCode, trackingUrl: order.consignment.trackingUrl } } : {}),
  };
}

async function getSafeOrder(orderId: string, siteId: string, customerAccountId?: string) {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      ecommerceOrder: {
        siteId,
        ...(customerAccountId ? { customerAccountId } : {}),
      },
    },
    select: {
      id: true,
      code: true,
      status: true,
      courierStatus: true,
      customerCollectable: true,
      deliveryCharge: true,
      createdAt: true,
      lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } },
      consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } },
      ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return publicOrderShape(order);
}

// ---------------------------------------------------------------------------
// Admin site management
// ---------------------------------------------------------------------------

const ECOMMERCE_SITE_LIST_PAGE_SIZE = 20;
const ecommerceSiteSummarySelect = {
  id: true,
  name: true,
  slug: true,
  publicBaseUrl: true,
  isActive: true,
  createdAt: true,
  configuration: { select: { catalogMode: true, codEnabled: true } },
  _count: { select: { stores: true, apiCredentials: true } },
} satisfies Prisma.EcommerceSiteSelect;
type EcommerceSiteSummaryRow = Prisma.EcommerceSiteGetPayload<{ select: typeof ecommerceSiteSummarySelect }>;

function ecommerceSiteSummary(site: EcommerceSiteSummaryRow) {
  return {
    id: site.id,
    name: site.name,
    slug: site.slug,
    publicBaseUrl: site.publicBaseUrl,
    isActive: site.isActive,
    createdAt: site.createdAt.toISOString(),
    catalogMode: site.configuration?.catalogMode ?? 'ALL_ACTIVE',
    codEnabled: site.configuration?.codEnabled ?? false,
    storeCount: site._count.stores,
    credentialCount: site._count.apiCredentials,
  };
}

export async function listEcommerceSites(user: SessionUser) {
  assertPermission(user, 'ecommerce.view');
  const sites = await prisma.ecommerceSite.findMany({ orderBy: { name: 'asc' }, select: ecommerceSiteSummarySelect });
  return sites.map(ecommerceSiteSummary);
}

export async function listEcommerceSitesPage(
  user: SessionUser,
  input: { query?: string; status?: 'all' | 'active' | 'inactive'; page?: number } = {},
) {
  assertPermission(user, 'ecommerce.view');
  const query = input.query?.trim().slice(0, 100) ?? '';
  const status = input.status ?? 'all';
  const requestedPage = Number.isSafeInteger(input.page) && (input.page ?? 0) > 0 ? input.page! : 1;
  const where: Prisma.EcommerceSiteWhereInput = {
    ...(query ? { OR: [
      { name: { contains: query, mode: 'insensitive' } },
      { slug: { contains: query, mode: 'insensitive' } },
      { publicBaseUrl: { contains: query, mode: 'insensitive' } },
    ] } : {}),
    ...(status === 'active' ? { isActive: true } : status === 'inactive' ? { isActive: false } : {}),
  };
  const total = await prisma.ecommerceSite.count({ where });
  const pageCount = Math.ceil(total / ECOMMERCE_SITE_LIST_PAGE_SIZE);
  const page = Math.min(requestedPage, Math.max(pageCount, 1));
  const sites = await prisma.ecommerceSite.findMany({
    where,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    skip: (page - 1) * ECOMMERCE_SITE_LIST_PAGE_SIZE,
    take: ECOMMERCE_SITE_LIST_PAGE_SIZE,
    select: ecommerceSiteSummarySelect,
  });
  return {
    sites: sites.map(ecommerceSiteSummary),
    query,
    status,
    page,
    pageSize: ECOMMERCE_SITE_LIST_PAGE_SIZE,
    pageCount,
    total,
  };
}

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

export async function getEcommerceSiteAdmin(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.view');
  const site = await prisma.ecommerceSite.findUnique({
    where: { id: siteId },
    include: {
      configuration: true,
      stores: { include: { store: { select: { id: true, name: true, code: true, type: true, isActive: true } } }, orderBy: { store: { name: 'asc' } } },
      apiCredentials: {
        orderBy: { createdAt: 'desc' },
        select: { id: true, label: true, keyPrefix: true, scopes: true, isTest: true, expiresAt: true, revokedAt: true, lastUsedAt: true, createdAt: true },
      },
      _count: { select: { orders: true, products: true, trackingLogs: true } },
    },
  });
  if (!site) throw new NotFoundError('Ecommerce site');
  return {
    id: site.id,
    name: site.name,
    slug: site.slug,
    publicBaseUrl: site.publicBaseUrl,
    isActive: site.isActive,
    createdAt: site.createdAt.toISOString(),
    configuration: site.configuration ? {
      orderStoreId: site.configuration.orderStoreId,
      allowLowStockOrders: site.configuration.allowLowStockOrders,
      currency: site.configuration.currency,
      codEnabled: site.configuration.codEnabled,
      guestCheckoutEnabled: site.configuration.guestCheckoutEnabled,
      defaultDeliveryCharge: String(site.configuration.defaultDeliveryCharge),
      freeShippingThreshold: site.configuration.freeShippingThreshold === null ? null : String(site.configuration.freeShippingThreshold),
      shippingRules: site.configuration.shippingRules,
      catalogMode: site.configuration.catalogMode,
      metaFeedEnabled: site.configuration.metaFeedEnabled,
      metaFeedTitle: site.configuration.metaFeedTitle,
      metaFeedDescription: site.configuration.metaFeedDescription,
      trackingWebhookUrl: user.isAdministrator || user.permissions.has('ecommerce.manage') ? site.configuration.trackingWebhookUrl : null,
      trackingWebhookSecretConfigured: Boolean(site.configuration.trackingWebhookSecret),
      metaFeedTokenConfigured: Boolean(site.configuration.feedTokenHash),
    } : null,
    stores: site.stores.map((binding) => ({
      storeId: binding.storeId,
      name: binding.store.name,
      code: binding.store.code,
      type: binding.store.type,
      isActive: binding.store.isActive,
      isOrderStore: site.configuration?.orderStoreId === binding.storeId,
    })),
    credentials: site.apiCredentials.map((credential) => ({
      ...credential,
      scopes: Array.isArray(credential.scopes) ? credential.scopes : [],
      expiresAt: credential.expiresAt?.toISOString() ?? null,
      revokedAt: credential.revokedAt?.toISOString() ?? null,
      lastUsedAt: credential.lastUsedAt?.toISOString() ?? null,
      createdAt: credential.createdAt.toISOString(),
    })),
    counts: { orders: site._count.orders, products: site._count.products, trackingLogs: site._count.trackingLogs },
  };
}

export async function listEcommerceStoreOptions(user: SessionUser) {
  assertPermission(user, 'ecommerce.manage');
  return prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, code: true, type: true } });
}

export async function listEcommerceProductOptions(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, configuration: { select: { catalogMode: true } } } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const [products, overrides] = await Promise.all([
    prisma.product.findMany({ where: { status: 'ACTIVE' }, orderBy: { title: 'asc' }, take: 1000, select: { id: true, title: true, baseSku: true, productType: true, category: { select: { name: true } } } }),
    prisma.ecommerceSiteProduct.findMany({ where: { siteId }, select: { productId: true, isPublished: true } }),
  ]);
  const mapped = new Map(overrides.map((entry) => [entry.productId, entry.isPublished]));
  const allActiveDefault = site.configuration?.catalogMode !== 'SELECTED';
  return products.map((product) => ({ ...product, isPublished: mapped.get(product.id) ?? allActiveDefault }));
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

export async function issueEcommerceCredential(user: SessionUser, input: { siteId: string; label: string; scopes: Array<'read' | 'write' | 'customer'>; expiresAt?: string | null }) {
  assertPermission(user, 'ecommerce.keys.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: input.siteId }, select: { id: true, isActive: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  if (!site.isActive) throw new ValidationError('Activate this site before issuing a credential.');
  if (input.expiresAt && new Date(input.expiresAt) <= new Date()) throw new ValidationError('Credential expiry must be in the future.', { expiresAt: ['Choose a future expiry'] });
  const secret = createApiCredentialSecret('live');
  const credential = await prisma.ecommerceApiCredential.create({
    data: {
      siteId: site.id,
      label: input.label,
      keyPrefix: secret.slice(0, 16),
      secretHash: sha256(secret),
      scopes: [...new Set(input.scopes)],
      createdById: user.id,
      createdByName: user.name,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    },
    select: { id: true, label: true, keyPrefix: true, scopes: true, expiresAt: true, createdAt: true },
  });
  return {
    credential: { ...credential, scopes: Array.isArray(credential.scopes) ? credential.scopes : [], expiresAt: credential.expiresAt?.toISOString() ?? null, createdAt: credential.createdAt.toISOString() },
    secret,
    shownOnce: true,
  };
}

export async function revokeEcommerceCredential(user: SessionUser, siteId: string, credentialId: string) {
  assertPermission(user, 'ecommerce.keys.manage');
  const result = await prisma.ecommerceApiCredential.updateMany({ where: { id: credentialId, siteId, revokedAt: null }, data: { revokedAt: new Date(), secretCiphertext: null } });
  if (result.count === 0) throw new NotFoundError('Active Ecommerce credential');
  return { credentialId, revoked: true };
}

export async function issueEcommerceFeedToken(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, configuration: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const token = `ec_feed_${randomBytes(32).toString('base64url')}`;
  const tokenHash = sha256(token);
  await withTransaction(async (tx) => {
    await tx.ecommerceSiteConfig.upsert({
      where: { siteId },
      create: { siteId, shippingRules: { districtCharges: {} } as Prisma.InputJsonObject, feedTokenHash: tokenHash },
      update: { feedTokenHash: tokenHash },
    });
    await recordActivity(tx, user, {
      module: 'ecommerce', action: 'FEED_TOKEN_ROTATE', entityType: 'EcommerceSite', entityId: siteId,
      beforeData: { configured: Boolean(site.configuration?.feedTokenHash) },
      afterData: { configured: true },
      reason: 'The previous feed token was invalidated. Plaintext is shown once and is not audited.',
    });
  });
  return { token, feedPath: `/api/ecommerce/v1/feeds/meta?token=${encodeURIComponent(token)}`, shownOnce: true };
}

export async function createShortLivedPlaygroundCredential(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.playground');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, isActive: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  if (!site.isActive) throw new ValidationError('Activate this site before using the playground.');
  const secret = createApiCredentialSecret('test');
  const expiresAt = new Date(Date.now() + 5 * 60_000);
  const credential = await prisma.ecommerceApiCredential.create({
    data: {
      siteId,
      label: `Temporary playground request — ${user.name}`.slice(0, 80),
      keyPrefix: secret.slice(0, 16),
      secretHash: sha256(secret),
      scopes: ['read', 'write', 'customer'],
      isTest: true,
      createdById: user.id,
      createdByName: user.name,
      expiresAt,
    },
    select: { id: true },
  });
  return { secret, credentialId: credential.id };
}

export async function deleteShortLivedPlaygroundCredential(user: SessionUser, siteId: string, credentialId: string) {
  assertPermission(user, 'ecommerce.playground');
  await prisma.ecommerceApiCredential.deleteMany({ where: { id: credentialId, siteId, isTest: true, createdById: user.id } });
}

export async function retryEcommerceTracking(user: SessionUser, siteId: string, logId: string) {
  assertPermission(user, 'ecommerce.tracking.retry');
  const result = await prisma.ecommerceTrackingLog.updateMany({
    where: { id: logId, siteId, status: { in: ['FAILED', 'RETRY'] } },
    data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), leaseToken: null, leaseExpiresAt: null, lastError: null, lastHttpStatus: null, deliveredAt: null },
  });
  if (!result.count) throw new NotFoundError('Retryable tracking delivery');
  return { logId, queued: true };
}

export async function listEcommerceTrackingLogs(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.tracking.view');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const logs = await prisma.ecommerceTrackingLog.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, orderId: true, eventType: true, status: true, attempts: true, nextAttemptAt: true, lastHttpStatus: true, lastError: true, deliveredAt: true, createdAt: true } });
  return logs.map((log) => ({ ...log, nextAttemptAt: log.nextAttemptAt.toISOString(), deliveredAt: log.deliveredAt?.toISOString() ?? null, createdAt: log.createdAt.toISOString() }));
}

// ---------------------------------------------------------------------------
// Public site-scoped catalogue, configuration and aggregate Available stock
// ---------------------------------------------------------------------------

const publicEcommerceConfigSchema = z.object({
  site: z.object({ name: z.string(), slug: z.string() }).strict(),
  currency: z.string(),
  codEnabled: z.boolean(),
  guestCheckoutEnabled: z.boolean(),
  allowLowStockOrders: z.boolean(),
  orderStoreConfigured: z.boolean(),
  defaultDeliveryCharge: z.string(),
  freeShippingThreshold: z.string().nullable(),
  shippingRules: z.object({
    defaultCharge: z.union([z.string(), z.number()]).optional(),
    districtCharges: z.record(z.string(), z.union([z.string(), z.number()])),
    deliveryChargeTemplates: z.array(z.object({
      name: z.string(),
      priority: z.number(),
      districts: z.array(z.string()),
      deliveryCharge: z.union([z.string(), z.number()]),
    }).strict()).optional(),
    freeShippingThreshold: z.union([z.string(), z.number(), z.null()]).optional(),
  }).strict(),
  catalogMode: z.enum(['ALL_ACTIVE', 'SELECTED']),
}).strict();

export async function getPublicEcommerceConfig(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceConfig(context.siteId),
    publicEcommerceConfigSchema,
    async () => {
      const config = requireSiteConfig(context);
      return {
        site: { name: context.site.name, slug: context.site.slug },
        currency: config.currency,
        codEnabled: config.codEnabled,
        guestCheckoutEnabled: config.guestCheckoutEnabled,
        allowLowStockOrders: config.allowLowStockOrders,
        orderStoreConfigured: Boolean(findConfiguredOrderStore(config.orderStoreId, inventoryStores(context))),
        defaultDeliveryCharge: String(config.defaultDeliveryCharge ?? '0.00'),
        freeShippingThreshold: config.freeShippingThreshold === null ? null : String(config.freeShippingThreshold),
        shippingRules: parseEcommerceShippingRules(config.shippingRules),
        catalogMode: config.catalogMode,
      };
    },
    { ttlSeconds: 60, jitterRatio: 0.1, staleWhileRevalidateSeconds: 30 },
  );
}

type ProductListFilters = {
  category?: string;
  brand?: string;
  featured?: boolean;
  minPrice?: string;
  maxPrice?: string;
};

const publicProductListCacheSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    title: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    imageUrl: z.string().nullable(),
    category: z.string(),
    brand: z.string().nullable(),
    variants: z.array(z.object({
      id: z.string(),
      sku: z.string(),
      title: z.string(),
      variant: z.string().nullable(),
      price: z.string(),
      listPrice: z.string(),
      imageUrl: z.string().nullable(),
    }).strict()),
  }).strict()),
  total: z.number().int().nonnegative(),
}).strict();

const PUBLIC_PRODUCTS_TTL_SECONDS = 30;

function productWhereWithSearch(context: EcommerceApiContext, query?: string, productId?: string, filters: ProductListFilters = {}): Prisma.ProductWhereInput {
  const where = productsForSiteWhere(context);
  where.stockItems = { some: { isActive: true } };
  if (productId) where.id = productId;
  if (filters.category) where.category = { slug: filters.category };
  if (filters.brand) where.brand = { slug: filters.brand };
  if (filters.featured !== undefined) where.isFeatured = filters.featured;
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    const range = {
      ...(filters.minPrice !== undefined ? { gte: new Prisma.Decimal(filters.minPrice) } : {}),
      ...(filters.maxPrice !== undefined ? { lte: new Prisma.Decimal(filters.maxPrice) } : {}),
    };
    where.stockItems = { some: { isActive: true, OR: [
      { discountPrice: range },
      { discountPrice: null, sellingPrice: range },
    ] } };
  }
  if (query) {
    where.OR = [
      { title: { contains: query, mode: 'insensitive' } },
      { slug: { contains: query, mode: 'insensitive' } },
      { baseSku: { contains: query, mode: 'insensitive' } },
      { stockItems: { some: { isActive: true, sku: { contains: query, mode: 'insensitive' } } } },
    ];
  }
  return where;
}

export async function listPublicEcommerceProducts(context: EcommerceApiContext, params: {
  q?: string; page?: number; pageSize?: number; productId?: string; productSlug?: string; excludeProductId?: string;
  category?: string; brand?: string; featured?: boolean; minPrice?: string; maxPrice?: string;
  sort?: 'title' | 'newest' | 'price_asc' | 'price_desc'; inStockOnly?: boolean;
}) {
  const stores = inventoryStores(context);
  const storeIds = stores.map((entry) => entry.storeId);
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(params.pageSize ?? 20, 100));
  const filters: ProductListFilters = { category: params.category, brand: params.brand, featured: params.featured, minPrice: params.minPrice, maxPrice: params.maxPrice };
  const searchQuery = params.q?.trim() || undefined;
  const where = productWhereWithSearch(context, searchQuery, params.productId, filters);
  if (params.productSlug) where.slug = params.productSlug;
  if (params.excludeProductId) where.id = { not: params.excludeProductId };
  if (params.inStockOnly) {
    const stockedIds = storeIds.length ? await prisma.inventoryBalance.findMany({
      where: { bucket: 'AVAILABLE', storeId: { in: storeIds }, quantity: { gt: 0 } },
      select: { stockItemId: true }, distinct: ['stockItemId'], take: 10_000,
    }) : [];
    where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), { stockItems: { some: { isActive: true, id: { in: stockedIds.map((entry) => entry.stockItemId) } } } }];
  }
  const priceSort = params.sort === 'price_asc' || params.sort === 'price_desc';

  const loadStaticProducts = async () => {
    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy: params.sort === 'newest' ? { createdAt: 'desc' } : { title: 'asc' },
        skip: priceSort ? 0 : (page - 1) * pageSize,
        take: priceSort ? 2000 : pageSize,
        select: {
          id: true,
          title: true,
          slug: true,
          description: true,
          primaryImage: true,
          category: { select: { name: true } },
          brand: { select: { name: true } },
          stockItems: {
            where: { isActive: true },
            orderBy: { title: 'asc' },
            select: {
              id: true,
              sku: true,
              title: true,
              variantLabel: true,
              listPrice: true,
              sellingPrice: true,
              discountPrice: true,
              imageUrl: true,
            },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);
    return {
      items: products.map((product) => ({
        id: product.id,
        title: product.title,
        slug: product.slug,
        description: product.description,
        imageUrl: product.primaryImage,
        category: product.category.name,
        brand: product.brand?.name ?? null,
        variants: product.stockItems.map((item) => ({
          id: item.id,
          sku: item.sku,
          title: item.title,
          variant: item.variantLabel,
          price: String(item.discountPrice ?? item.sellingPrice),
          listPrice: String(item.listPrice),
          imageUrl: item.imageUrl ?? product.primaryImage,
        })),
      })),
      total,
    };
  };

  const cacheParams = {
    q: searchQuery ?? null,
    page,
    pageSize,
    productId: params.productId ?? null,
    productSlug: params.productSlug ?? null,
    excludeProductId: params.excludeProductId ?? null,
    category: params.category ?? null,
    brand: params.brand ?? null,
    featured: params.featured ?? null,
    minPrice: params.minPrice ?? null,
    maxPrice: params.maxPrice ?? null,
    sort: params.sort ?? null,
  } as const;
  // Availability and in-stock filtering are deliberately read live on every
  // request. The shared cache contains only public catalogue fields and counts.
  // Search text is user-controlled and may contain contact data; keep free-form
  // search and in-stock filtered reads on PostgreSQL instead of Redis.
  const cacheable = !params.inStockOnly && !searchQuery;
  const staticResult = cacheable
    ? await cacheAside(
        cacheKeys.publicEcommerceProducts(context.siteId, cacheParams),
        publicProductListCacheSchema,
        loadStaticProducts,
        { ttlSeconds: PUBLIC_PRODUCTS_TTL_SECONDS, jitterRatio: 0.1 },
      )
    : await loadStaticProducts();

  const stockItemIds = [...new Set(staticResult.items.flatMap((product) => product.variants.map((item) => item.id)))];
  const availability = await getAggregatedAvailability(prisma, context, stockItemIds);
  const data = staticResult.items.map((product) => ({
    ...product,
    variants: product.variants.map((item) => {
      const available = availability.get(item.id) ?? 0;
      return { ...item, available, inStock: available > 0 };
    }),
  }));
  const sorted = priceSort ? [...data].sort((left, right) => {
    const leftPrice = Math.min(...left.variants.map((item) => Number(item.price)), Number.POSITIVE_INFINITY);
    const rightPrice = Math.min(...right.variants.map((item) => Number(item.price)), Number.POSITIVE_INFINITY);
    return params.sort === 'price_asc' ? leftPrice - rightPrice : rightPrice - leftPrice;
  }) : data;
  const pageItems = priceSort ? sorted.slice((page - 1) * pageSize, page * pageSize) : sorted;
  return { items: pageItems, page, pageSize, total: staticResult.total, pageCount: Math.ceil(staticResult.total / pageSize) };
}

const publicProductLookupCacheSchema = z.string().nullable();

function isSafeProductLookupIdentifier(identifier: string): boolean {
  if (identifier.length < 1 || identifier.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(identifier)) return false;
  // Do not retain phone-like identifiers or credentials even as hashed keys.
  const phoneCandidate = identifier.replace(/-/g, '');
  return !/^\d{7,15}$/.test(phoneCandidate) && !/^ec-(?:live|test|feed)-/i.test(identifier);
}

export async function getPublicEcommerceProduct(context: EcommerceApiContext, identifier: string) {
  const loadProductId = async () => {
    const product = await prisma.product.findFirst({
      where: { AND: [productsForSiteWhere(context), { OR: [{ id: identifier }, { slug: identifier }] }] },
      select: { id: true },
    });
    return product?.id ?? null;
  };
  const productId = isSafeProductLookupIdentifier(identifier)
    ? await cacheAside(
        cacheKeys.publicEcommerceProductLookup(context.siteId, identifier),
        publicProductLookupCacheSchema,
        loadProductId,
        { ttlSeconds: 30, jitterRatio: 0.1 },
      )
    : await loadProductId();
  if (!productId) return null;
  const result = await listPublicEcommerceProducts(context, { productId, page: 1, pageSize: 1 });
  return result.items[0] ?? null;
}

const publicCategoryListSchema = z.array(z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  parentId: z.string().nullable(),
  productCount: z.number().int().nonnegative(),
}).strict());

const publicBrandListSchema = z.array(z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  productCount: z.number().int().nonnegative(),
}).strict());

const PUBLIC_CATALOGUE_TTL_SECONDS = 300;

export async function listPublicEcommerceCategories(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceCategories(context.siteId),
    publicCategoryListSchema,
    async () => {
      const categories = await prisma.category.findMany({
        where: { isActive: true, products: { some: productsForSiteWhere(context) } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, slug: true, parentId: true, _count: { select: { products: { where: productsForSiteWhere(context) } } } },
      });
      return categories.map(({ _count, ...category }) => ({ ...category, productCount: _count.products }));
    },
    { ttlSeconds: PUBLIC_CATALOGUE_TTL_SECONDS, jitterRatio: 0.15, staleWhileRevalidateSeconds: 60 },
  );
}

export async function listPublicEcommerceBrands(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceBrands(context.siteId),
    publicBrandListSchema,
    async () => {
      const brands = await prisma.brand.findMany({
        where: { isActive: true, products: { some: productsForSiteWhere(context) } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, slug: true, _count: { select: { products: { where: productsForSiteWhere(context) } } } },
      });
      return brands.map(({ _count, ...brand }) => ({ ...brand, productCount: _count.products }));
    },
    { ttlSeconds: PUBLIC_CATALOGUE_TTL_SECONDS, jitterRatio: 0.15, staleWhileRevalidateSeconds: 60 },
  );
}

export async function getPublicEcommerceRelatedProducts(context: EcommerceApiContext, identifier: string, limit = 8) {
  const product = await prisma.product.findFirst({
    where: { AND: [productsForSiteWhere(context), { OR: [{ id: identifier }, { slug: identifier }] }] },
    select: { id: true, category: { select: { slug: true } } },
  });
  if (!product) return [];
  const results = await listPublicEcommerceProducts(context, { category: product.category.slug, excludeProductId: product.id, page: 1, pageSize: Math.max(1, Math.min(limit, 20)) });
  return results.items;
}

export async function getPublicEcommerceSearchSuggestions(context: EcommerceApiContext, query: string) {
  const cleaned = query.trim().slice(0, 100);
  if (cleaned.length < 2) return { query: cleaned, suggestions: [] };
  const products = await listPublicEcommerceProducts(context, { q: cleaned, page: 1, pageSize: 8 });
  return { query: cleaned, suggestions: products.items.map((product) => ({ id: product.id, title: product.title, slug: product.slug, imageUrl: product.imageUrl, price: product.variants.length ? product.variants[0].price : null })) };
}

export async function getPublicEcommerceInventoryBulk(context: EcommerceApiContext, input: { stockItemIds?: string[]; skus?: string[] }) {
  const stockItems = await prisma.stockItem.findMany({
    where: {
      isActive: true,
      ...(input.stockItemIds ? { id: { in: input.stockItemIds } } : { sku: { in: input.skus ?? [] } }),
      product: productWhereWithSearch(context),
    },
    orderBy: { sku: 'asc' },
    select: { id: true, sku: true, title: true, variantLabel: true, product: { select: { title: true } } },
  });
  const availability = await getAggregatedAvailability(prisma, context, stockItems.map((item) => item.id));
  return stockItems.map((item) => {
    const available = availability.get(item.id) ?? 0;
    return { stockItemId: item.id, sku: item.sku, title: item.product.title, variant: item.variantLabel, available, inStock: available > 0 };
  });
}

export async function getPublicEcommerceInventory(context: EcommerceApiContext, input: { stockItemId?: string; sku?: string }) {
  const stockItem = await prisma.stockItem.findFirst({
    where: {
      isActive: true,
      ...(input.stockItemId ? { id: input.stockItemId } : { sku: input.sku }),
      product: productWhereWithSearch(context),
    },
    select: { id: true, sku: true, title: true, variantLabel: true, product: { select: { title: true } } },
  });
  if (!stockItem) throw new NotFoundError('Published catalogue item');
  const available = (await getAggregatedAvailability(prisma, context, [stockItem.id])).get(stockItem.id) ?? 0;
  return {
    stockItemId: stockItem.id,
    sku: stockItem.sku,
    title: stockItem.product.title,
    variant: stockItem.variantLabel,
    available,
    inStock: available > 0,
  };
}

async function getPurchasableItems(tx: Pick<Tx, 'stockItem'>, context: EcommerceApiContext, input: Array<{ stockItemId: string; quantity: number }>) {
  const where: Prisma.StockItemWhereInput = {
    id: { in: input.map((item) => item.stockItemId) },
    isActive: true,
    product: productsForSiteWhere(context),
  };
  const items = await tx.stockItem.findMany({ where, select: { id: true, sku: true, sellingPrice: true, discountPrice: true, product: { select: { title: true } } } });
  if (items.length !== input.length) throw new ValidationError('One or more items are not published for this storefront.');
  return input.map((requested) => {
    const item = items.find((candidate) => candidate.id === requested.stockItemId)!;
    return { stockItemId: item.id, quantity: requested.quantity, unitPrice: String(item.discountPrice ?? item.sellingPrice), title: item.product.title };
  });
}

export async function quoteEcommerceCart(context: EcommerceApiContext, input: EcommerceCartQuoteInput) {
  const config = requireSiteConfig(context);
  const items = await getPurchasableItems(prisma, context, input.items);
  const availability = await getAggregatedAvailability(prisma, context, items.map((item) => item.stockItemId));
  const stockSufficient = isAggregateStockSufficient(items, availability);
  const orderStoreConfigured = Boolean(findConfiguredOrderStore(config.orderStoreId, inventoryStores(context)));
  const linePricing = items.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice }));
  const subtotal = priceOrder({ lines: linePricing });
  const coupon = input.couponCode ? await resolveEcommerceCoupon(prisma, context, input.couponCode, subtotal.customerCollectable) : null;
  const discounted = priceOrder({ lines: linePricing, orderDiscountType: coupon?.discountType, orderDiscountValue: coupon?.discountValue });
  const deliveryCharge = shippingCharge(context, discounted.customerCollectable.toString(), input.deliveryDistrict);
  const finalTotals = priceOrder({ lines: linePricing, orderDiscountType: coupon?.discountType, orderDiscountValue: coupon?.discountValue, deliveryCharge });
  return {
    currency: config.currency,
    items: items.map((item) => ({
      stockItemId: item.stockItemId,
      title: item.title,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      available: availability.get(item.stockItemId) ?? 0,
      inStock: (availability.get(item.stockItemId) ?? 0) > 0,
    })),
    stockSufficient,
    orderStoreConfigured,
    canPlaceOrder: config.codEnabled && orderStoreConfigured && (config.allowLowStockOrders || stockSufficient),
    subtotal: subtotal.customerCollectable.toFixed(2),
    discount: finalTotals.orderDiscountAmount.toFixed(2),
    couponCode: coupon?.code ?? null,
    deliveryCharge: finalTotals.deliveryCharge.toFixed(2),
    customerCollectable: finalTotals.customerCollectable.toFixed(2),
    codAvailable: config.codEnabled,
  };
}

export async function getEcommerceShippingQuote(context: EcommerceApiContext, input: { subtotal: string | number; district: string }) {
  const district = canonicalDistrict(input.district);
  if (!isKnownDistrict(district)) throw new ValidationError('Choose a valid Bangladesh district.');
  const charge = shippingCharge(context, input.subtotal, district);
  return { district, currency: requireSiteConfig(context).currency, deliveryCharge: charge };
}

export async function previewEcommerceDeliveryRates(user: SessionUser, input: EcommerceDeliveryRatesPreviewInput) {
  assertPermission(user, 'ecommerce.manage');
  const config = {
    defaultDeliveryCharge: dec(input.defaultDeliveryCharge),
    freeShippingThreshold: input.freeShippingThreshold === null ? null : dec(input.freeShippingThreshold),
    shippingRules: input.shippingRules,
  };
  return {
    subtotal: dec(input.subtotal).toFixed(2),
    currency: 'BDT' as const,
    rates: previewEcommerceDistrictDeliveryRates(config, input.subtotal),
  };
}

async function resolveEcommerceCoupon(
  db: Pick<Tx, 'ecommerceCoupon'>,
  context: EcommerceApiContext,
  code: string,
  subtotal: Prisma.Decimal | string | number,
) {
  const normalizedCode = code.trim().toUpperCase();
  const coupon = await db.ecommerceCoupon.findFirst({
    where: { siteId: context.siteId, code: normalizedCode, isActive: true },
    select: { id: true, code: true, discountType: true, discountValue: true, minSubtotal: true, startsAt: true, expiresAt: true, maxUses: true, usageCount: true },
  });
  const now = new Date();
  if (!coupon || (coupon.startsAt && coupon.startsAt > now) || (coupon.expiresAt && coupon.expiresAt <= now) || (coupon.maxUses !== null && coupon.usageCount >= coupon.maxUses)) {
    throw new ValidationError('This coupon code is not valid for this storefront.');
  }
  if (dec(String(subtotal)).lessThan(coupon.minSubtotal)) throw new ValidationError('The cart subtotal does not meet this coupon’s minimum.');
  if (coupon.discountType !== 'FIXED' && coupon.discountType !== 'PERCENT') throw new ValidationError('This coupon is not configured correctly.');
  return { ...coupon, discountType: coupon.discountType as 'FIXED' | 'PERCENT', discountValue: String(coupon.discountValue) };
}

async function consumeEcommerceCoupon(tx: Tx, context: EcommerceApiContext, coupon: { id: string; maxUses: number | null }) {
  const now = new Date();
  const result = await tx.ecommerceCoupon.updateMany({
    where: {
      id: coupon.id,
      siteId: context.siteId,
      isActive: true,
      ...(coupon.maxUses === null ? {} : { usageCount: { lt: coupon.maxUses } }),
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ],
    },
    data: { usageCount: { increment: 1 } },
  });
  if (result.count !== 1) throw new ConflictError('This coupon is no longer available.');
}

export async function listPublicEcommerceCoupons(context: EcommerceApiContext) {
  const now = new Date();
  return prisma.ecommerceCoupon.findMany({
    where: { siteId: context.siteId, isActive: true, OR: [{ startsAt: null }, { startsAt: { lte: now } }], AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] },
    orderBy: { code: 'asc' },
    select: { code: true, discountType: true, discountValue: true, minSubtotal: true, expiresAt: true },
  }).then((coupons) => coupons.map((coupon) => ({ ...coupon, discountValue: String(coupon.discountValue), minSubtotal: String(coupon.minSubtotal), expiresAt: coupon.expiresAt?.toISOString() ?? null })));
}

export async function validatePublicEcommerceCoupon(context: EcommerceApiContext, input: { code: string; subtotal: string | number }) {
  const coupon = await resolveEcommerceCoupon(prisma, context, input.code, input.subtotal);
  const preview = priceOrder({ lines: [{ quantity: 1, unitPrice: input.subtotal }], orderDiscountType: coupon.discountType, orderDiscountValue: coupon.discountValue });
  return { valid: true, code: coupon.code, discountType: coupon.discountType, discountValue: coupon.discountValue, estimatedDiscount: preview.orderDiscountAmount.toFixed(2), currency: requireSiteConfig(context).currency };
}

function readCartToken(request: Request): string {
  const token = request.headers.get('x-ecommerce-cart-token')?.trim();
  if (!token || token.length < 20 || token.length > 200) throw new ApiRequestError(401, 'CART_TOKEN_REQUIRED', 'A valid X-Ecommerce-Cart-Token is required.');
  return token;
}

async function getOwnedEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string, identity?: EcommerceCustomerIdentity | null) {
  const tokenHash = sha256(readCartToken(request));
  const cart = await prisma.ecommerceCart.findFirst({ where: { id: cartId, siteId: context.siteId, tokenHash, expiresAt: { gt: new Date() } } });
  if (!cart) throw new NotFoundError('Cart');
  if (cart.customerAccountId && cart.customerAccountId !== identity?.accountId) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Sign in to the customer account that owns this cart.');
  }
  return cart;
}

function cartItemsFromJson(value: Prisma.JsonValue): Array<{ stockItemId: string; quantity: number }> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is { stockItemId: string; quantity: number } => Boolean(item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { stockItemId?: unknown }).stockItemId === 'string' && Number.isInteger((item as { quantity?: unknown }).quantity) && Number((item as { quantity: number }).quantity) > 0));
}

function ecommerceCartShape(cart: { id: string; items: Prisma.JsonValue; couponCode: string | null; expiresAt: Date }) {
  return { id: cart.id, items: cartItemsFromJson(cart.items), couponCode: cart.couponCode, expiresAt: cart.expiresAt.toISOString() };
}

export async function createEcommerceCart(context: EcommerceApiContext, request: Request) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const token = randomBytes(32).toString('base64url');
  const cart = await prisma.ecommerceCart.create({ data: {
    siteId: context.siteId,
    customerAccountId: customer?.accountId ?? null,
    tokenHash: sha256(token),
    items: [] as Prisma.InputJsonArray,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
  } });
  return { ...ecommerceCartShape(cart), cartToken: token };
}

export async function getEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const cart = await getOwnedEcommerceCart(context, request, cartId, customer);
  const items = cartItemsFromJson(cart.items);
  const quote = items.length ? await quoteEcommerceCart(context, { items, ...(cart.couponCode ? { couponCode: cart.couponCode } : {}) }) : null;
  return { ...ecommerceCartShape(cart), quote };
}

export async function updateEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string, input: { items?: Array<{ stockItemId: string; quantity: number }>; couponCode?: string | null }) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const cart = await getOwnedEcommerceCart(context, request, cartId, customer);
  const nextItems = input.items ?? cartItemsFromJson(cart.items);
  if (nextItems.length) await getPurchasableItems(prisma, context, nextItems);
  const updated = await prisma.ecommerceCart.update({ where: { id: cart.id }, data: {
    ...(input.items ? { items: input.items as Prisma.InputJsonArray } : {}),
    ...(input.couponCode !== undefined ? { couponCode: input.couponCode || null } : {}),
  } });
  return ecommerceCartShape(updated);
}

export async function deleteEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const cart = await getOwnedEcommerceCart(context, request, cartId, customer);
  await prisma.ecommerceCart.delete({ where: { id: cart.id } });
  return { deleted: true };
}

export async function mergeEcommerceCart(context: EcommerceApiContext, request: Request, targetCartId: string, sourceCartId: string, sourceCartToken: string) {
  const customer = await getEcommerceCustomerIdentity(context, request);
  const target = await getOwnedEcommerceCart(context, request, targetCartId, customer);
  const source = await prisma.ecommerceCart.findFirst({ where: { id: sourceCartId, siteId: context.siteId, tokenHash: sha256(sourceCartToken), expiresAt: { gt: new Date() } } });
  if (!source) throw new NotFoundError('Source cart');
  if (source.customerAccountId && source.customerAccountId !== customer?.accountId) throw new ApiRequestError(403, 'FORBIDDEN', 'The source cart is not available to this customer.');
  if (source.id === target.id) return { ...ecommerceCartShape(target), merged: false };
  const quantities = new Map<string, number>();
  for (const item of [...cartItemsFromJson(target.items), ...cartItemsFromJson(source.items)]) {
    quantities.set(item.stockItemId, (quantities.get(item.stockItemId) ?? 0) + item.quantity);
  }
  const items = [...quantities].map(([stockItemId, quantity]) => ({ stockItemId, quantity }));
  if (items.length > 50 || items.some((item) => item.quantity > 999)) throw new ValidationError('The merged cart exceeds the supported item limits.');
  await getPurchasableItems(prisma, context, items);
  const merged = await prisma.ecommerceCart.update({ where: { id: target.id }, data: { items: items as Prisma.InputJsonArray, customerAccountId: customer!.accountId, couponCode: target.couponCode ?? source.couponCode } });
  await prisma.ecommerceCart.delete({ where: { id: source.id } });
  return { ...ecommerceCartShape(merged), merged: true };
}

export async function validateEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string) {
  const cart = await getEcommerceCart(context, request, cartId);
  if (!cart.items.length) throw new ValidationError('Add at least one item before validating the cart.');
  return cart.quote;
}

// ---------------------------------------------------------------------------
// Ecommerce checkout, idempotent order creation, customer accounts and access
// ---------------------------------------------------------------------------

function formatOrderFromTransaction(order: {
  id: string;
  code: string;
  status: string;
  courierStatus: string;
  customerCollectable: Prisma.Decimal;
  deliveryCharge: Prisma.Decimal;
  createdAt: Date;
  lines: Array<{ id: string; productTitle: string; variantLabel: string | null; sku: string; quantity: number; unitPrice: Prisma.Decimal; lineTotal: Prisma.Decimal; status: string }>;
  consignment: { provider: string; trackingCode: string | null; trackingUrl: string | null } | null;
  ecommerceOrder?: { paymentMethod: string; paymentStatus: string } | null;
}, currency: string, purchaseEventId: string, paymentMethod: 'COD' | 'BKASH' = 'COD', paymentStatus: 'UNPAID' | 'PENDING' = 'UNPAID') {
  return { ...publicOrderShape({ ...order, ecommerceOrder: order.ecommerceOrder ?? { paymentMethod, paymentStatus } }), currency, purchaseEventId };
}

export function stableEcommercePurchaseEventId(orderId: string): string {
  return `purchase_${sha256(orderId).slice(0, 48)}`;
}

export async function placeEcommerceOrder(
  context: EcommerceApiContext,
  input: EcommercePlaceOrderInput | Omit<EcommerceBkashCheckoutInput, 'returnUrl'>,
  idempotencyKey: string,
  customer?: EcommerceCustomerIdentity | null,
  options: { allowPendingBkash?: boolean; deferPurchaseTracking?: boolean } = {},
) {
  const paymentMethod = input.paymentMethod ?? 'COD';
  if (paymentMethod === 'BKASH' && !options.allowPendingBkash) {
    throw new ValidationError('Use POST /payments/bkash to start a bKash checkout.');
  }
  if (paymentMethod === 'BKASH' && context.isTest) {
    throw new ValidationError('bKash payments cannot be started with a temporary test credential.');
  }
  const normalizedInput = {
    ...input,
    deliveryDistrict: canonicalDistrict(input.deliveryDistrict),
  };
  const requestHash = requestDigest({ order: normalizedInput, customerAccountId: customer?.accountId ?? null });
  const scopedKey = scopedOrderIdempotencyKey(context.siteId, idempotencyKey);

  const createOrReplay = async () => withTransaction(async (tx) => {
    const existing = await tx.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('This Idempotency-Key was already used with a different order request.');
      if (!existing.orderId) throw new ConflictError('The original order request is still being processed. Retry shortly.');
      const order = await tx.order.findFirst({
        where: { id: existing.orderId, ecommerceOrder: { siteId: context.siteId, customerAccountId: customer?.accountId ?? null } },
        select: { id: true, code: true, status: true, courierStatus: true, customerCollectable: true, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } }, ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } } },
      });
      if (!order) throw new NotFoundError('Order');
      const replayCurrency = context.site.configuration?.currency ?? 'BDT';
      return formatOrderFromTransaction(order, replayCurrency, input.purchaseEventId ?? stableEcommercePurchaseEventId(order.id));
    }

    const config = requireSiteConfig(context);
    if (paymentMethod === 'COD' && !config.codEnabled) throw new ValidationError('Cash on delivery is not enabled for this storefront.');
    if (!customer && !config.guestCheckoutEnabled) throw new ValidationError('Sign in to a customer account before checking out.');
    const binding = configuredOrderStore(context);
    const actor = apiActor(context.site, [binding.storeId], customer?.accountId, customer?.name);

    await tx.ecommerceIdempotencyRecord.create({ data: { siteId: context.siteId, key: idempotencyKey, requestHash } });
    const purchased = await getPurchasableItems(tx, context, input.items);
    const aggregateAvailability = await getAggregatedAvailability(tx, context, purchased.map((item) => item.stockItemId));
    if (!config.allowLowStockOrders && !isAggregateStockSufficient(purchased, aggregateAvailability)) {
      throw new ValidationError('One or more items do not have enough aggregate Available stock for this storefront.', {
        items: ['Low-aggregate-stock orders are disabled for this site'],
      });
    }
    const linePricing = purchased.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice }));
    const subtotal = priceOrder({ lines: linePricing });
    const coupon = input.couponCode ? await resolveEcommerceCoupon(tx, context, input.couponCode, subtotal.customerCollectable) : null;
    const discounted = priceOrder({ lines: linePricing, orderDiscountType: coupon?.discountType, orderDiscountValue: coupon?.discountValue });
    const deliveryCharge = shippingCharge(context, discounted.customerCollectable.toString(), normalizedInput.deliveryDistrict);
    const stockItems = purchased.map((item) => ({ stockItemId: item.stockItemId, quantity: item.quantity, unitPrice: item.unitPrice }));
    const createInput = {
      storeId: binding.storeId,
      channel: 'WEBSITE' as const,
      orderDate: '',
      customerId: customer?.customerId ?? null,
      customerName: customer?.name ?? input.customerName,
      customerPhone: customer?.phone ?? input.customerPhone,
      customerAltPhone: customer?.altPhone ?? input.customerAltPhone ?? null,
      deliveryAddress: input.deliveryAddress,
      deliveryDistrict: normalizedInput.deliveryDistrict,
      deliveryUpazila: input.deliveryUpazila ?? null,
      deliveryNote: input.deliveryNote ?? null,
      saveCustomer: false,
      internalNote: null,
      courierNote: null,
      lines: stockItems.map((item) => ({ stockItemId: item.stockItemId, quantity: item.quantity, unitPrice: item.unitPrice, discountType: null, discountValue: null })),
      initialStatus: 'PENDING' as const,
      deliveryCharge,
      orderDiscountType: coupon?.discountType ?? null,
      orderDiscountValue: coupon?.discountValue ?? null,
      amountPaid: null,
      idempotencyKey: scopedKey,
    };
    const ecommerceContext: EcommerceOrderCreateContext = {
      siteId: context.siteId,
      customerAccountId: customer?.accountId ?? null,
      requestHash,
      externalOrderId: input.externalOrderId ?? null,
      isTest: context.isTest,
      paymentMethod,
      paymentStatus: paymentMethod === 'BKASH' ? 'PENDING' : 'UNPAID',
    };
    const created = await createOrder(actor, createInput, tx, ecommerceContext);
    if (coupon) await consumeEcommerceCoupon(tx, context, coupon);
    const order = await tx.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { id: true, code: true, status: true, courierStatus: true, customerCollectable: true, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } }, ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } } },
    });
    await tx.ecommerceIdempotencyRecord.update({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } }, data: { orderId: created.id } });
    return formatOrderFromTransaction(order, config.currency, input.purchaseEventId ?? stableEcommercePurchaseEventId(order.id));
  });

  let result: Awaited<ReturnType<typeof createOrReplay>>;
  try {
    result = await createOrReplay();
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const existing = await prisma.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('This Idempotency-Key was already used with a different order request.');
      if (existing.orderId) {
        const order = await getSafeOrder(existing.orderId, context.siteId, customer?.accountId);
        return { ...order, purchaseEventId: input.purchaseEventId ?? stableEcommercePurchaseEventId(existing.orderId) };
      }
    }
    throw error;
  }

  // Server-side Purchase delivery is best-effort and isolated from the order
  // transaction. Playground/test credentials never emit live provider events.
  if (!context.isTest && paymentMethod === 'COD' && !options.deferPurchaseTracking) {
    try {
      const { enqueueEcommercePurchaseEvent } = await import('@/features/ecommerce/application/event-tracking');
      await enqueueEcommercePurchaseEvent(context, result.id, result.purchaseEventId);
    } catch (error) {
      console.error('[ecommerce-tracking] Purchase mapping/enqueue failed', error instanceof Error ? error.name : 'UnknownError');
    }
  }
  return result;
}

async function createCustomerSession(accountId: string, siteId: string) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_DAYS * 24 * 60 * 60_000);
  await prisma.ecommerceCustomerSession.create({ data: { siteId, accountId, tokenHash: sha256(token), expiresAt } });
  return { token, expiresAt: expiresAt.toISOString() };
}

function defaultAddressFirst<T extends { isDefault: boolean }>(addresses: T[]): T[] {
  const ordered = [...addresses];
  const selectedDefault = ordered.findIndex((address) => address.isDefault);
  if (selectedDefault > 0) ordered.unshift(ordered.splice(selectedDefault, 1)[0]);
  return ordered.map((address, index) => ({ ...address, isDefault: index === 0 }));
}

function customerPublicShape(identity: { id: string; name: string; email: string | null; phone: string | null; altPhone: string | null; addresses?: Array<{ id: string; label: string | null; addressLine: string; district: string; upazila: string | null; postCode: string | null; isDefault: boolean }> }) {
  return {
    id: identity.id,
    name: identity.name,
    email: identity.email,
    phone: identity.phone,
    altPhone: identity.altPhone,
    ...(identity.addresses ? { addresses: identity.addresses.map((address) => ({ ...address })) } : {}),
  };
}

export async function registerEcommerceCustomer(context: EcommerceApiContext, input: EcommerceRegisterInput) {
  const existing = await prisma.ecommerceCustomerAccount.findFirst({ where: { siteId: context.siteId, OR: [{ email: input.email }, { phone: input.phone }] }, select: { id: true } });
  if (existing) throw new ConflictError('An account with that email or phone already exists for this storefront.');
  const passwordHash = await hashPassword(input.password);
  const actor = apiActor(context.site, []);
  const addresses = defaultAddressFirst(input.addresses);
  const account = await withTransaction(async (tx) => {
    const customer = await createCustomer(actor, {
      name: input.name,
      primaryPhone: input.phone,
      altPhone: null,
      email: input.email,
      notes: null,
      addresses,
    }, tx);
    return tx.ecommerceCustomerAccount.create({
      data: { siteId: context.siteId, customerId: customer.id, email: input.email, phone: input.phone, passwordHash },
      select: { id: true, siteId: true, customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
    });
  });
  const session = await createCustomerSession(account.id, account.siteId);
  return { customer: customerPublicShape({ id: account.customerId, name: account.customer.name, email: account.email, phone: account.phone, altPhone: account.customer.altPhone, addresses: account.customer.addresses }), customerToken: session.token, expiresAt: session.expiresAt };
}

export async function loginEcommerceCustomer(context: EcommerceApiContext, input: { login: string; password: string }) {
  const login = input.login.trim();
  const normalizedPhone = normalizePhone(login) ?? login.replace(/[\s()-]/g, '');
  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { siteId: context.siteId, isActive: true, OR: [{ email: login.toLowerCase() }, { phone: normalizedPhone }] },
    select: { id: true, siteId: true, customerId: true, email: true, phone: true, passwordHash: true, customer: { select: { name: true, altPhone: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
  });
  const valid = account ? await verifyPassword({ hash: account.passwordHash, password: input.password }).catch(() => false) : false;
  if (!account || !valid) throw new ApiRequestError(401, 'INVALID_CREDENTIALS', 'The email/phone or password is incorrect.');
  const session = await createCustomerSession(account.id, account.siteId);
  return { customer: customerPublicShape({ id: account.customerId, name: account.customer.name, email: account.email, phone: account.phone, altPhone: account.customer.altPhone, addresses: account.customer.addresses }), customerToken: session.token, expiresAt: session.expiresAt };
}

export async function changeEcommerceCustomerPassword(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, input: { currentPassword: string; newPassword: string }) {
  const account = await prisma.ecommerceCustomerAccount.findFirst({ where: { id: identity.accountId, siteId: context.siteId, isActive: true }, select: { id: true, passwordHash: true } });
  const valid = account ? await verifyPassword({ hash: account.passwordHash, password: input.currentPassword }).catch(() => false) : false;
  if (!account || !valid) throw new ApiRequestError(401, 'INVALID_CREDENTIALS', 'The current password is incorrect.');
  const passwordHash = await hashPassword(input.newPassword);
  await withTransaction(async (tx) => {
    await tx.ecommerceCustomerAccount.update({ where: { id: account.id }, data: { passwordHash } });
    await tx.ecommerceCustomerSession.updateMany({ where: { siteId: context.siteId, accountId: account.id, id: { not: identity.sessionId }, revokedAt: null }, data: { revokedAt: new Date() } });
  });
  return { passwordUpdated: true, otherSessionsRevoked: true };
}

export async function getEcommerceCustomerIdentity(context: EcommerceApiContext, request: Request, required = true): Promise<EcommerceCustomerIdentity | null> {
  const token = request.headers.get('x-ecommerce-customer-token')?.trim();
  if (!token) {
    if (required) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Sign in to a customer account to access this resource.');
    return null;
  }
  if (token.length < 20 || token.length > 200) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Customer session is invalid or expired.');
  const session = await prisma.ecommerceCustomerSession.findFirst({
    where: { siteId: context.siteId, tokenHash: sha256(token), revokedAt: null, expiresAt: { gt: new Date() }, account: { isActive: true } },
    select: { id: true, siteId: true, account: { select: { id: true, customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true } } } } },
  });
  if (!session) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Customer session is invalid or expired.');
  await prisma.ecommerceCustomerSession.updateMany({ where: { id: session.id, siteId: context.siteId, revokedAt: null }, data: { lastUsedAt: new Date() } });
  return {
    sessionId: session.id,
    accountId: session.account.id,
    siteId: session.siteId,
    customerId: session.account.customerId,
    name: session.account.customer.name,
    email: session.account.email,
    phone: session.account.phone,
    altPhone: session.account.customer.altPhone,
  };
}

export async function logoutEcommerceCustomer(context: EcommerceApiContext, request: Request) {
  const token = request.headers.get('x-ecommerce-customer-token')?.trim();
  if (!token) return { loggedOut: true };
  await prisma.ecommerceCustomerSession.updateMany({ where: { siteId: context.siteId, tokenHash: sha256(token), revokedAt: null }, data: { revokedAt: new Date() } });
  return { loggedOut: true };
}

export async function getEcommerceCustomerProfile(context: EcommerceApiContext, identity: EcommerceCustomerIdentity) {
  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { id: identity.accountId, siteId: context.siteId, isActive: true },
    select: { id: true, customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
  });
  if (!account) throw new NotFoundError('Customer account');
  return customerPublicShape({ id: account.customerId, name: account.customer.name, email: account.email, phone: account.phone, altPhone: account.customer.altPhone, addresses: account.customer.addresses });
}

export async function updateEcommerceCustomerProfile(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, patch: {
  name?: string; phone?: string; altPhone?: string | null; email?: string | null;
  addresses?: Array<{ id?: string | null; label?: string | null; addressLine: string; district: string; upazila?: string | null; postCode?: string | null; isDefault: boolean }>;
}) {
  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { id: identity.accountId, siteId: context.siteId, isActive: true },
    select: { id: true, customerId: true, email: true, phone: true, customer: { select: { id: true, name: true, primaryPhone: true, altPhone: true, email: true, notes: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
  });
  if (!account) throw new NotFoundError('Customer account');
  const nextEmail = patch.email === undefined ? account.email : patch.email || null;
  const nextPhone = patch.phone ?? account.phone ?? '';
  if (!nextPhone) throw new ValidationError('A valid customer phone number is required.', { phone: ['Required'] });
  if (nextEmail || nextPhone) {
    const duplicate = await prisma.ecommerceCustomerAccount.findFirst({
      where: { siteId: context.siteId, id: { not: account.id }, OR: [ ...(nextEmail ? [{ email: nextEmail }] : []), ...(nextPhone ? [{ phone: nextPhone }] : []) ] },
      select: { id: true },
    });
    if (duplicate) throw new ConflictError('That email or phone is already linked to an account on this storefront.');
  }
  const addresses: CustomerInput['addresses'] = defaultAddressFirst((patch.addresses ?? account.customer.addresses).map((address) => ({
    id: address.id ?? null,
    label: address.label ?? null,
    addressLine: address.addressLine,
    district: address.district,
    upazila: address.upazila ?? null,
    postCode: address.postCode ?? null,
    isDefault: address.isDefault ?? false,
  })));
  const customerInput: CustomerInput & { id: string } = {
    id: account.customerId,
    name: patch.name ?? account.customer.name,
    primaryPhone: nextPhone,
    altPhone: patch.altPhone === undefined ? account.customer.altPhone : patch.altPhone,
    email: nextEmail,
    notes: account.customer.notes,
    addresses,
  };
  await withTransaction(async (tx) => {
    await updateCustomer(apiActor(context.site, associatedStoreIds(context), identity.accountId, customerInput.name), customerInput, tx);
    await tx.ecommerceCustomerAccount.update({ where: { id: account.id }, data: { email: nextEmail, phone: nextPhone } });
  });
  return getEcommerceCustomerProfile(context, identity);
}

export async function addEcommerceCustomerAddress(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, address: {
  label?: string | null; addressLine: string; district: string; upazila?: string | null; postCode?: string | null; isDefault: boolean;
}) {
  const profile = await prisma.ecommerceCustomerAccount.findFirst({ where: { id: identity.accountId, siteId: context.siteId, isActive: true }, select: { customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true, notes: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: { createdAt: 'asc' } } } } } });
  if (!profile) throw new NotFoundError('Customer account');
  if (profile.customer.addresses.length >= 10) throw new ValidationError('A customer can save up to 10 addresses.');
  const addresses = [
    ...profile.customer.addresses.map((entry) => ({ ...entry, isDefault: address.isDefault ? false : entry.isDefault })),
    { ...address, id: null, isDefault: address.isDefault || profile.customer.addresses.length === 0 },
  ];
  return updateEcommerceCustomerProfile(context, identity, { addresses });
}

export async function deleteEcommerceCustomerAddress(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, addressId: string) {
  const profile = await getEcommerceCustomerProfile(context, identity);
  if (!profile.addresses?.some((address) => address.id === addressId)) throw new NotFoundError('Customer address');
  return updateEcommerceCustomerProfile(context, identity, { addresses: profile.addresses.filter((address) => address.id !== addressId) });
}

export async function listEcommerceCustomerOrders(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, page: number, pageSize: number) {
  const where = { ecommerceOrder: { siteId: context.siteId, customerAccountId: identity.accountId } } satisfies Prisma.OrderWhereInput;
  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, code: true, status: true, courierStatus: true, customerCollectable: true, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } }, ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } } },
    }),
    prisma.order.count({ where }),
  ]);
  return { items: orders.map((order) => publicOrderShape(order)), page, pageSize, total, pageCount: Math.ceil(total / pageSize) };
}

export async function getEcommerceCustomerOrder(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string) {
  return getSafeOrder(orderId, context.siteId, identity.accountId);
}

export async function cancelEcommerceCustomerOrder(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string, reason: string) {
  const owned = await prisma.ecommerceOrder.findFirst({
    where: { orderId, siteId: context.siteId, customerAccountId: identity.accountId },
    select: { orderId: true, order: { select: { storeId: true } } },
  });
  if (!owned) throw new NotFoundError('Order');
  // Store bindings may have changed since placement. The order itself is site- and
  // account-scoped, so authorize the existing-order transition in its own store.
  const actor = apiActor(context.site, [owned.order.storeId], identity.accountId, identity.name);
  await changeOrderStatus(actor, { orderId, status: 'CANCELLED', reason });
  return getSafeOrder(orderId, context.siteId, identity.accountId);
}

export async function getEcommerceCustomerOrderTracking(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, ecommerceOrder: { siteId: context.siteId, customerAccountId: identity.accountId } },
    select: {
      id: true,
      code: true,
      status: true,
      courierStatus: true,
      createdAt: true,
      updatedAt: true,
      consignment: { select: { provider: true, trackingCode: true, trackingUrl: true, status: true, submittedAt: true } },
      statusHistory: { orderBy: { createdAt: 'asc' }, select: { fromStatus: true, toStatus: true, scope: true, createdAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return {
    id: order.id,
    code: order.code,
    status: publicOrderStatus(order.status),
    courierStatus: order.courierStatus,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    tracking: order.consignment ? {
      provider: order.consignment.provider,
      trackingCode: order.consignment.trackingCode,
      trackingUrl: order.consignment.trackingUrl,
      status: order.consignment.status,
      submittedAt: order.consignment.submittedAt.toISOString(),
    } : null,
    events: order.statusHistory.map((event) => ({ from: event.fromStatus ? publicOrderStatus(event.fromStatus) : null, to: publicOrderStatus(event.toStatus), scope: event.scope, at: event.createdAt.toISOString() })),
  };
}

export async function getEcommerceGuestOrderTracking(context: EcommerceApiContext, input: { code: string; phone: string }) {
  const normalizedPhone = normalizePhone(input.phone) ?? input.phone.replace(/[\s()-]/g, '');
  const order = await prisma.order.findFirst({
    where: {
      code: input.code,
      customerPhone: normalizedPhone,
      ecommerceOrder: { siteId: context.siteId },
    },
    select: {
      id: true, code: true, status: true, courierStatus: true, createdAt: true, updatedAt: true,
      consignment: { select: { provider: true, trackingCode: true, trackingUrl: true, status: true, submittedAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return {
    id: order.id,
    code: order.code,
    status: publicOrderStatus(order.status),
    courierStatus: order.courierStatus,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    tracking: order.consignment ? {
      provider: order.consignment.provider,
      trackingCode: order.consignment.trackingCode,
      trackingUrl: order.consignment.trackingUrl,
      status: order.consignment.status,
      submittedAt: order.consignment.submittedAt.toISOString(),
    } : null,
  };
}

// ---------------------------------------------------------------------------
// Meta Commerce CSV catalogue feed (read-only; API-key/site scoped)
// ---------------------------------------------------------------------------

function csvField(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function absolutePublicUrl(baseUrl: string, pathOrUrl: string | null): string {
  if (!pathOrUrl) return '';
  try {
    const url = new URL(pathOrUrl, `${baseUrl.replace(/\/$/, '')}/`);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
  } catch {
    return '';
  }
}

export async function buildMetaCommerceFeed(context: EcommerceApiContext): Promise<{ body: string; fileName: string }> {
  const config = requireSiteConfig(context);
  if (!config.metaFeedEnabled || !context.site.publicBaseUrl) throw new NotFoundError('Enabled Meta product feed');
  const stores = inventoryStores(context);
  const storeIds = stores.map((entry) => entry.storeId);
  const products = await prisma.product.findMany({
    where: productWhereWithSearch(context),
    orderBy: { title: 'asc' },
    take: MAX_FEED_ITEMS,
    select: {
      id: true,
      title: true,
      slug: true,
      description: true,
      primaryImage: true,
      brand: { select: { name: true } },
      stockItems: {
        where: { isActive: true },
        orderBy: { sku: 'asc' },
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          sellingPrice: true,
          discountPrice: true,
          imageUrl: true,
          balances: { where: { bucket: 'AVAILABLE', ...(storeIds.length ? { storeId: { in: storeIds } } : { storeId: '__none__' }) }, select: { quantity: true } },
        },
      },
    },
  });
  const fields = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'brand'];
  const rows = [fields.map(csvField).join(',')];
  for (const product of products) {
    for (const item of product.stockItems) {
      const available = item.balances.reduce((total, balance) => total + balance.quantity, 0);
      const price = String(item.discountPrice ?? item.sellingPrice);
      const link = new URL(`/products/${encodeURIComponent(product.slug)}?sku=${encodeURIComponent(item.sku)}`, `${context.site.publicBaseUrl.replace(/\/$/, '')}/`).toString();
      rows.push([
        item.sku,
        item.variantLabel ? `${product.title} - ${item.variantLabel}` : product.title,
        product.description ?? '',
        available > 0 ? 'in stock' : 'out of stock',
        'new',
        `${price} ${config.currency}`,
        link,
        absolutePublicUrl(context.site.publicBaseUrl, item.imageUrl ?? product.primaryImage),
        product.brand?.name ?? '',
      ].map(csvField).join(','));
    }
  }
  return { body: `${rows.join('\n')}\n`, fileName: `${context.site.slug}-meta-catalog.csv` };
}
