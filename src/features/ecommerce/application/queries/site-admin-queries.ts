import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';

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

export function assertPermission(user: SessionUser, permission: PermissionKey): void {
  if (!user.isAdministrator && !user.permissions.has(permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to perform this action.`);
  }
}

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
