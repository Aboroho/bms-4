import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { normalizePhone } from '@/lib/validation/phone';
import type { SessionUser } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';
import { canonicalDistrict, isKnownDistrict } from '@/lib/geo/bd-locations';
import { dec } from '@/lib/money';
import { priceOrder } from '@/features/orders/pricing';
import { getAvailability } from '@/features/inventory/service';
import { createCustomer, updateCustomer } from '@/features/customers/service';
import type { CustomerInput } from '@/features/customers/schemas';
import { changeOrderStatus, createOrder, type EcommerceOrderCreateContext } from '@/features/orders/service';
import {
  createApiCredentialSecret,
  decryptEcommerceSecret,
  encryptEcommerceSecret,
  sha256,
  type EcommerceApiContext,
} from '@/features/ecommerce/credentials';
import { assertHttpsPublicWebhookUrl } from '@/features/ecommerce/webhook-security';
import type {
  CreateEcommerceSiteInput,
  EcommerceCartQuoteInput,
  EcommercePlaceOrderInput,
  EcommerceRegisterInput,
  UpdateEcommerceSiteInput,
} from '@/features/ecommerce/schemas';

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

function orderStores(context: EcommerceApiContext): EcommerceStoreBinding[] {
  return context.site.stores.filter((entry) => entry.acceptsOrders && entry.store.isActive);
}

function inventoryStores(context: EcommerceApiContext): EcommerceStoreBinding[] {
  return context.site.stores.filter((entry) => entry.publishesInventory && entry.store.isActive);
}

function assertStoreForOrder(context: EcommerceApiContext, storeId: string): EcommerceStoreBinding {
  const binding = orderStores(context).find((entry) => entry.storeId === storeId);
  if (!binding) throw new ValidationError('Choose an active order-fulfilment store configured for this storefront.', { storeId: ['Store is not enabled for this site'] });
  return binding;
}

function defaultOrderStore(context: EcommerceApiContext): EcommerceStoreBinding {
  const allowed = orderStores(context);
  const config = requireSiteConfig(context);
  const selected = allowed.find((entry) => entry.storeId === config.defaultStoreId) ?? allowed[0];
  if (!selected) throw new ValidationError('No active fulfilment store is configured for this storefront.');
  return selected;
}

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

function parseShippingRules(value: unknown): { defaultCharge?: string | number; districtCharges: Record<string, string | number>; freeShippingThreshold?: string | number | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { districtCharges: {} };
  const raw = value as { defaultCharge?: unknown; districtCharges?: unknown; freeShippingThreshold?: unknown };
  const districtCharges: Record<string, string | number> = {};
  if (raw.districtCharges && typeof raw.districtCharges === 'object' && !Array.isArray(raw.districtCharges)) {
    for (const [district, amount] of Object.entries(raw.districtCharges)) {
      if ((typeof amount === 'string' || typeof amount === 'number') && Number.isFinite(Number(amount)) && Number(amount) >= 0) {
        districtCharges[canonicalDistrict(district)] = amount;
      }
    }
  }
  return {
    ...(typeof raw.defaultCharge === 'string' || typeof raw.defaultCharge === 'number' ? { defaultCharge: raw.defaultCharge } : {}),
    districtCharges,
    ...(typeof raw.freeShippingThreshold === 'string' || typeof raw.freeShippingThreshold === 'number' || raw.freeShippingThreshold === null
      ? { freeShippingThreshold: raw.freeShippingThreshold as string | number | null }
      : {}),
  };
}

function shippingCharge(context: EcommerceApiContext, subtotal: string | number, district?: string | null): string {
  const config = requireSiteConfig(context);
  const rules = parseShippingRules(config.shippingRules);
  const canonical = district ? canonicalDistrict(district) : '';
  const districtCharge = canonical
    ? Object.entries(rules.districtCharges).find(([key]) => key.toLowerCase() === canonical.toLowerCase())?.[1]
    : undefined;
  const defaultCharge = rules.defaultCharge ?? String(config.defaultDeliveryCharge ?? '0');
  const amount = districtCharge ?? defaultCharge;
  const freeThreshold = rules.freeShippingThreshold ?? config.freeShippingThreshold;
  if (freeThreshold !== null && freeThreshold !== undefined && dec(subtotal).greaterThanOrEqualTo(dec(String(freeThreshold)))) return '0.00';
  return dec(amount).toFixed(2);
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
  lines: Array<{ id: string; productTitle: string; variantLabel: string | null; sku: string; quantity: number; unitPrice: Prisma.Decimal | string | number; lineTotal: Prisma.Decimal | string | number; status?: string }>;
  consignment?: { provider: string; trackingCode: string | null; trackingUrl: string | null } | null;
}) {
  return {
    id: order.id,
    code: order.code,
    status: order.status,
    courierStatus: order.courierStatus,
    paymentMethod: 'COD' as const,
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
      ...(line.status ? { status: line.status } : {}),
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
    },
  });
  if (!order) throw new NotFoundError('Order');
  return publicOrderShape(order);
}

// ---------------------------------------------------------------------------
// Admin site management
// ---------------------------------------------------------------------------

export async function listEcommerceSites(user: SessionUser) {
  assertPermission(user, 'ecommerce.view');
  const sites = await prisma.ecommerceSite.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      slug: true,
      publicBaseUrl: true,
      isActive: true,
      createdAt: true,
      configuration: { select: { catalogMode: true, codEnabled: true } },
      _count: { select: { stores: true, apiCredentials: true } },
    },
  });
  return sites.map((site) => ({
    ...site,
    createdAt: site.createdAt.toISOString(),
    catalogMode: site.configuration?.catalogMode ?? 'ALL_ACTIVE',
    codEnabled: site.configuration?.codEnabled ?? false,
    storeCount: site._count.stores,
    credentialCount: site._count.apiCredentials,
    configuration: undefined,
    _count: undefined,
  }));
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
      defaultStoreId: site.configuration.defaultStoreId,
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
    } : null,
    stores: site.stores.map((binding) => ({
      storeId: binding.storeId,
      name: binding.store.name,
      code: binding.store.code,
      type: binding.store.type,
      isActive: binding.store.isActive,
      acceptsOrders: binding.acceptsOrders,
      publishesInventory: binding.publishesInventory,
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
  return withTransaction(async (tx) => {
    const existing = await tx.ecommerceSite.findUnique({
      where: { id: input.siteId },
      include: { configuration: true, stores: { select: { storeId: true, acceptsOrders: true, store: { select: { isActive: true } } } } },
    });
    if (!existing) throw new NotFoundError('Ecommerce site');
    const nextPublicBaseUrl = input.publicBaseUrl === undefined ? existing.publicBaseUrl : input.publicBaseUrl;
    const nextFeedEnabled = input.metaFeedEnabled ?? existing.configuration?.metaFeedEnabled ?? false;
    if (nextFeedEnabled && !nextPublicBaseUrl) throw new ValidationError('Set the public HTTPS storefront URL before enabling the Meta feed.', { publicBaseUrl: ['Required for product links'] });
    if (input.defaultStoreId && !existing.stores.some((binding) => binding.storeId === input.defaultStoreId && binding.acceptsOrders && binding.store.isActive)) {
      throw new ValidationError('The default fulfilment store must be enabled for orders on this site.', { defaultStoreId: ['Choose an enabled order store'] });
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
    if (input.defaultStoreId !== undefined) { configData.defaultStoreId = input.defaultStoreId; createData.defaultStoreId = input.defaultStoreId; }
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
    return { siteId: input.siteId, updated: true };
  });
}

export async function updateEcommerceStores(user: SessionUser, siteId: string, stores: Array<{ storeId: string; acceptsOrders: boolean; publishesInventory: boolean }>) {
  assertPermission(user, 'ecommerce.manage');
  const ids = stores.map((entry) => entry.storeId);
  const existingStores = await prisma.store.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true } });
  if (existingStores.length !== ids.length) throw new ValidationError('One or more selected stores are missing or inactive.');
  return withTransaction(async (tx) => {
    const site = await tx.ecommerceSite.findUnique({ where: { id: siteId }, include: { configuration: true } });
    if (!site) throw new NotFoundError('Ecommerce site');
    if (site.configuration?.defaultStoreId && !stores.some((entry) => entry.storeId === site.configuration?.defaultStoreId && entry.acceptsOrders)) {
      await tx.ecommerceSiteConfig.update({ where: { siteId }, data: { defaultStoreId: null } });
    }
    await tx.ecommerceSiteStore.deleteMany({ where: { siteId, ...(ids.length ? { storeId: { notIn: ids } } : {}) } });
    for (const entry of stores) {
      await tx.ecommerceSiteStore.upsert({
        where: { siteId_storeId: { siteId, storeId: entry.storeId } },
        create: { siteId, storeId: entry.storeId, acceptsOrders: entry.acceptsOrders, publishesInventory: entry.publishesInventory },
        update: { acceptsOrders: entry.acceptsOrders, publishesInventory: entry.publishesInventory },
      });
    }
    return { siteId, stores: stores.length };
  });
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

export async function getOrCreatePlaygroundSecret(user: SessionUser, siteId: string): Promise<string> {
  assertPermission(user, 'ecommerce.playground');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, isActive: true, name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  if (!site.isActive) throw new ValidationError('Activate this site before using the playground.');
  const now = new Date();
  const existing = await prisma.ecommerceApiCredential.findFirst({
    where: { siteId, isTest: true, createdById: user.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], secretCiphertext: { not: null } },
    orderBy: { createdAt: 'desc' },
    select: { secretCiphertext: true },
  });
  if (existing?.secretCiphertext) return decryptEcommerceSecret(existing.secretCiphertext);
  const secret = createApiCredentialSecret('test');
  await prisma.ecommerceApiCredential.create({
    data: {
      siteId,
      label: `Admin playground — ${user.name}`.slice(0, 80),
      keyPrefix: secret.slice(0, 16),
      secretHash: sha256(secret),
      secretCiphertext: encryptEcommerceSecret(secret),
      scopes: ['read', 'write', 'customer'],
      isTest: true,
      createdById: user.id,
      createdByName: user.name,
    },
  });
  return secret;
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
// Public site-scoped catalogue, configuration and store-wise Available stock
// ---------------------------------------------------------------------------

export function getPublicEcommerceConfig(context: EcommerceApiContext) {
  const config = requireSiteConfig(context);
  return {
    site: { name: context.site.name, slug: context.site.slug },
    currency: config.currency,
    codEnabled: config.codEnabled,
    guestCheckoutEnabled: config.guestCheckoutEnabled,
    defaultDeliveryCharge: String(config.defaultDeliveryCharge ?? '0.00'),
    freeShippingThreshold: config.freeShippingThreshold === null ? null : String(config.freeShippingThreshold),
    shippingRules: parseShippingRules(config.shippingRules),
    catalogMode: config.catalogMode,
    stores: context.site.stores.filter((entry) => entry.store.isActive).map((entry) => ({
      id: entry.storeId,
      name: entry.store.name,
      code: entry.store.code,
      acceptsOrders: entry.acceptsOrders,
      publishesInventory: entry.publishesInventory,
    })),
  };
}

function productWhereWithSearch(context: EcommerceApiContext, query?: string, productId?: string): Prisma.ProductWhereInput {
  const where = productsForSiteWhere(context);
  where.stockItems = { some: { isActive: true } };
  if (productId) where.id = productId;
  if (query) {
    where.OR = [
      { title: { contains: query } },
      { slug: { contains: query } },
      { baseSku: { contains: query } },
      { stockItems: { some: { isActive: true, sku: { contains: query } } } },
    ];
  }
  return where;
}

export async function listPublicEcommerceProducts(context: EcommerceApiContext, params: { q?: string; page?: number; pageSize?: number; productId?: string }) {
  const stores = inventoryStores(context);
  const storeIds = stores.map((entry) => entry.storeId);
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(params.pageSize ?? 20, 100));
  const where = productWhereWithSearch(context, params.q, params.productId);
  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { title: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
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
            balances: {
              where: { bucket: 'AVAILABLE', ...(storeIds.length ? { storeId: { in: storeIds } } : { storeId: '__none__' }) },
              select: { quantity: true, storeId: true },
            },
          },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  const data = products.map((product) => {
    const items = product.stockItems.map((item) => {
      const balanceByStore = new Map(item.balances.map((balance) => [balance.storeId, balance.quantity]));
      return {
        id: item.id,
        sku: item.sku,
        title: item.title,
        variant: item.variantLabel,
        price: String(item.discountPrice ?? item.sellingPrice),
        listPrice: String(item.listPrice),
        imageUrl: item.imageUrl ?? product.primaryImage,
        availabilityByStore: stores.map((store) => ({
          storeId: store.storeId,
          storeCode: store.store.code,
          storeName: store.store.name,
          available: balanceByStore.get(store.storeId) ?? 0,
        })),
      };
    });
    return {
      id: product.id,
      title: product.title,
      slug: product.slug,
      description: product.description,
      imageUrl: product.primaryImage,
      category: product.category.name,
      brand: product.brand?.name ?? null,
      variants: items,
    };
  });
  return { items: data, page, pageSize, total, pageCount: Math.ceil(total / pageSize) };
}

export async function getPublicEcommerceInventory(context: EcommerceApiContext, input: { stockItemId?: string; sku?: string }) {
  const stores = inventoryStores(context);
  const stockItem = await prisma.stockItem.findFirst({
    where: {
      isActive: true,
      ...(input.stockItemId ? { id: input.stockItemId } : { sku: input.sku }),
      product: productWhereWithSearch(context),
    },
    select: { id: true, sku: true, title: true, variantLabel: true, product: { select: { title: true } } },
  });
  if (!stockItem) throw new NotFoundError('Published catalogue item');
  const balances = stores.length ? await prisma.inventoryBalance.findMany({
    where: { stockItemId: stockItem.id, bucket: 'AVAILABLE', storeId: { in: stores.map((entry) => entry.storeId) } },
    select: { storeId: true, quantity: true },
  }) : [];
  const byStore = new Map(balances.map((balance) => [balance.storeId, balance.quantity]));
  return {
    stockItemId: stockItem.id,
    sku: stockItem.sku,
    title: stockItem.product.title,
    variant: stockItem.variantLabel,
    availableByStore: stores.map((store) => ({ storeId: store.storeId, storeCode: store.store.code, storeName: store.store.name, available: byStore.get(store.storeId) ?? 0 })),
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
  const binding = input.storeId ? assertStoreForOrder(context, input.storeId) : defaultOrderStore(context);
  const items = await getPurchasableItems(prisma, context, input.items);
  const availability = binding.publishesInventory
    ? await getAvailability(binding.storeId, items.map((item) => item.stockItemId))
    : null;
  const totals = priceOrder({ lines: items.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice })) });
  const deliveryCharge = shippingCharge(context, totals.customerCollectable.toString(), input.deliveryDistrict);
  const finalTotals = priceOrder({ lines: items.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice })), deliveryCharge });
  return {
    store: { id: binding.storeId, code: binding.store.code, name: binding.store.name, publishesInventory: binding.publishesInventory },
    currency: config.currency,
    items: items.map((item) => ({
      stockItemId: item.stockItemId,
      title: item.title,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      available: availability ? availability.get(item.stockItemId)?.available ?? 0 : null,
    })),
    subtotal: totals.customerCollectable.toFixed(2),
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
}, currency: string) {
  return { ...publicOrderShape(order), currency };
}

export async function placeEcommerceOrder(
  context: EcommerceApiContext,
  input: EcommercePlaceOrderInput,
  idempotencyKey: string,
  customer?: EcommerceCustomerIdentity | null,
) {
  const config = requireSiteConfig(context);
  if (!config.codEnabled || input.paymentMethod !== 'COD') throw new ValidationError('Cash on delivery is not enabled for this storefront.');
  if (!customer && !config.guestCheckoutEnabled) throw new ValidationError('Sign in to a customer account before checking out.');
  const binding = input.storeId ? assertStoreForOrder(context, input.storeId) : defaultOrderStore(context);
  const normalizedInput = {
    ...input,
    deliveryDistrict: canonicalDistrict(input.deliveryDistrict),
  };
  const requestHash = requestDigest({ order: normalizedInput, customerAccountId: customer?.accountId ?? null });
  const scopedKey = scopedOrderIdempotencyKey(context.siteId, idempotencyKey);
  const stores = orderStores(context).map((entry) => entry.storeId);
  const actor = apiActor(context.site, stores, customer?.accountId, customer?.name);

  const createOrReplay = async () => withTransaction(async (tx) => {
    const existing = await tx.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('This Idempotency-Key was already used with a different order request.');
      if (!existing.orderId) throw new ConflictError('The original order request is still being processed. Retry shortly.');
      const order = await tx.order.findFirst({
        where: { id: existing.orderId, ecommerceOrder: { siteId: context.siteId, customerAccountId: customer?.accountId ?? null } },
        select: { id: true, code: true, status: true, courierStatus: true, customerCollectable: true, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } } },
      });
      if (!order) throw new NotFoundError('Order');
      return formatOrderFromTransaction(order, config.currency);
    }

    await tx.ecommerceIdempotencyRecord.create({ data: { siteId: context.siteId, key: idempotencyKey, requestHash } });
    const purchased = await getPurchasableItems(tx, context, input.items);
    const subtotal = priceOrder({ lines: purchased.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice })) });
    const deliveryCharge = shippingCharge(context, subtotal.customerCollectable.toString(), normalizedInput.deliveryDistrict);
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
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
      idempotencyKey: scopedKey,
    };
    const ecommerceContext: EcommerceOrderCreateContext = {
      siteId: context.siteId,
      customerAccountId: customer?.accountId ?? null,
      requestHash,
      externalOrderId: input.externalOrderId ?? null,
      isTest: context.isTest,
    };
    const created = await createOrder(actor, createInput, tx, ecommerceContext);
    const order = await tx.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { id: true, code: true, status: true, courierStatus: true, customerCollectable: true, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } } },
    });
    await tx.ecommerceIdempotencyRecord.update({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } }, data: { orderId: created.id } });
    return formatOrderFromTransaction(order, config.currency);
  });

  try {
    return await createOrReplay();
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const existing = await prisma.ecommerceIdempotencyRecord.findUnique({ where: { siteId_key: { siteId: context.siteId, key: idempotencyKey } } });
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('This Idempotency-Key was already used with a different order request.');
      if (existing.orderId) return getSafeOrder(existing.orderId, context.siteId, customer?.accountId);
    }
    throw error;
  }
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
    await updateCustomer(apiActor(context.site, orderStores(context).map((entry) => entry.storeId), identity.accountId, customerInput.name), customerInput, tx);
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
      select: { id: true, code: true, status: true, courierStatus: true, customerCollectable: true, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } } },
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
    status: order.status,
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
    events: order.statusHistory.map((event) => ({ from: event.fromStatus, to: event.toStatus, scope: event.scope, at: event.createdAt.toISOString() })),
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
