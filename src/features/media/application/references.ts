import 'server-only';

import type { Prisma, PrismaClient } from '@prisma/client';

import { prisma } from '@/lib/db';
import { storageKeyFromUrl, type MediaUrlConfig } from '../domain/keys';
import type { MediaContext } from './context';

export type ReferenceEntry = { fieldName: string; url: string | null | undefined };
type Tx = Prisma.TransactionClient;

/**
 * Media reference synchronisation.
 *
 * References are never counted from a stored counter — they are rows. Every
 * entity write that can change an image URL calls the matching `sync*`
 * function inside the same transaction, which replaces that source's rows
 * with the exact set of managed URLs the entity now holds. External URLs
 * (non-library http(s) links) produce no rows: only files imported into the
 * library are assets.
 */

async function assetIdForUrl(tx: Tx, url: string, urlConfig: MediaUrlConfig): Promise<string | null> {
  const key = storageKeyFromUrl(url, urlConfig);
  if (!key) return null;
  const asset = await tx.mediaAsset.findUnique({ where: { storageKey: key }, select: { id: true } });
  if (asset) return asset.id;
  const alias = await tx.mediaAlias.findUnique({ where: { legacyKey: key }, select: { assetId: true } });
  return alias?.assetId ?? null;
}

/** Replaces all reference rows for one source with its current entry set. */
export async function replaceReferences(
  tx: Tx,
  sourceType: string,
  sourceId: string,
  entries: ReferenceEntry[],
  urlConfig: MediaUrlConfig,
): Promise<void> {
  const resolved: Array<{ assetId: string; fieldName: string; url: string }> = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const url = entry.url?.trim();
    if (!url) continue;
    const assetId = await assetIdForUrl(tx, url, urlConfig);
    if (!assetId) continue;
    const dedupeKey = `${assetId}|${entry.fieldName}|${url}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    resolved.push({ assetId, fieldName: entry.fieldName, url });
  }
  await tx.mediaReference.deleteMany({ where: { sourceType, sourceId } });
  if (resolved.length > 0) {
    await tx.mediaReference.createMany({
      data: resolved.map((row) => ({ assetId: row.assetId, sourceType, sourceId, fieldName: row.fieldName, url: row.url })),
    });
  }
}

export async function removeReferencesForSource(tx: Tx, sourceType: string, sourceId: string | string[]): Promise<void> {
  await tx.mediaReference.deleteMany({ where: { sourceType, sourceId: { in: Array.isArray(sourceId) ? sourceId : [sourceId] } } });
}

/** Managed-media URLs embedded in rich-text HTML (src/href/linked images). */
export function extractManagedUrlsFromHtml(html: string | null | undefined, urlConfig: MediaUrlConfig): string[] {
  if (!html) return [];
  const found = new Set<string>();
  const pattern = /(?:\/api\/uploads\/|\/media\/|https?:\/\/[^\s"'<>)]+)[^\s"'<>)]*/g;
  for (const match of html.matchAll(pattern)) {
    const candidate = match[0].replace(/[.,;:!?]+$/, '');
    if (storageKeyFromUrl(candidate, urlConfig)) found.add(candidate);
  }
  return [...found];
}

/** Managed-media URLs anywhere inside a JSON configuration document. */
export function extractManagedUrlsFromJson(value: unknown, urlConfig: MediaUrlConfig): string[] {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      if (storageKeyFromUrl(node, urlConfig)) found.add(node);
      else for (const url of extractManagedUrlsFromHtml(node, urlConfig)) found.add(url);
    } else if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(visit);
    }
  };
  visit(value);
  return [...found];
}

export async function syncProductReferences(tx: Tx, productId: string, urlConfig: MediaUrlConfig): Promise<void> {
  const product = await tx.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      primaryImage: true,
      socialImage: true,
      descriptionHtml: true,
      shortDescriptionHtml: true,
      images: { select: { url: true } },
      attributes: {
        select: {
          values: { select: { id: true, imageUrl: true } },
        },
      },
      variants: { select: { id: true, imageUrl: true } },
    },
  });
  if (!product) {
    await removeReferencesForSource(tx, 'Product', productId);
    return;
  }
  await replaceReferences(tx, 'Product', productId, [
    { fieldName: 'primaryImage', url: product.primaryImage },
    { fieldName: 'socialImage', url: product.socialImage },
    ...product.images.map((image) => ({ fieldName: 'galleryImage', url: image.url })),
    ...extractManagedUrlsFromHtml(product.descriptionHtml, urlConfig).map((url) => ({ fieldName: 'descriptionHtml', url })),
    ...extractManagedUrlsFromHtml(product.shortDescriptionHtml, urlConfig).map((url) => ({ fieldName: 'shortDescriptionHtml', url })),
  ], urlConfig);
  for (const variant of product.variants) {
    await replaceReferences(tx, 'ProductVariant', variant.id, [{ fieldName: 'imageUrl', url: variant.imageUrl }], urlConfig);
  }
  for (const attribute of product.attributes) {
    for (const value of attribute.values) {
      await replaceReferences(tx, 'ProductAttributeValue', value.id, [{ fieldName: 'imageUrl', url: value.imageUrl }], urlConfig);
    }
  }
}

export async function syncAttributeValueReference(tx: Tx, attributeValueId: string, urlConfig: MediaUrlConfig): Promise<void> {
  const rows = await tx.productAttributeValue.findMany({ where: { attributeValueId }, select: { id: true, imageUrl: true } });
  for (const row of rows) {
    await replaceReferences(tx, 'ProductAttributeValue', row.id, [{ fieldName: 'imageUrl', url: row.imageUrl }], urlConfig);
  }
}

export async function syncBannerReferences(tx: Tx, bannerId: string, urlConfig: MediaUrlConfig): Promise<void> {
  const banner = await tx.ecommerceBanner.findUnique({ where: { id: bannerId }, select: { imageUrl: true, mobileImageUrl: true } });
  if (!banner) {
    await removeReferencesForSource(tx, 'EcommerceBanner', bannerId);
    return;
  }
  await replaceReferences(tx, 'EcommerceBanner', bannerId, [
    { fieldName: 'imageUrl', url: banner.imageUrl },
    { fieldName: 'mobileImageUrl', url: banner.mobileImageUrl },
  ], urlConfig);
}

export async function syncSiteReferences(tx: Tx, siteId: string, urlConfig: MediaUrlConfig): Promise<void> {
  const site = await tx.ecommerceSite.findUnique({ where: { id: siteId }, select: { logoUrl: true } });
  if (!site) {
    await removeReferencesForSource(tx, 'EcommerceSite', siteId);
    return;
  }
  await replaceReferences(tx, 'EcommerceSite', siteId, [{ fieldName: 'logoUrl', url: site.logoUrl }], urlConfig);
}

export async function syncGeneralSettingsReferences(tx: Tx, urlConfig: MediaUrlConfig): Promise<void> {
  const row = await tx.appSetting.findUnique({ where: { key: 'general' }, select: { value: true } });
  const general = (row?.value ?? {}) as Record<string, unknown>;
  await replaceReferences(tx, 'GeneralSettings', 'general', [
    { fieldName: 'logoUrl', url: typeof general.logoUrl === 'string' ? general.logoUrl : null },
    { fieldName: 'dashboardIconUrl', url: typeof general.dashboardIconUrl === 'string' ? general.dashboardIconUrl : null },
  ], urlConfig);
}

/** AppSetting key holding the POS printing documents configuration. */
export const PRINTING_SETTINGS_SETTING_KEY = 'pos.printing_settings';

export async function syncPrintSettingReferences(tx: Tx, urlConfig: MediaUrlConfig): Promise<void> {
  const row = await tx.appSetting.findUnique({ where: { key: PRINTING_SETTINGS_SETTING_KEY }, select: { value: true } });
  const urls = extractManagedUrlsFromJson(row?.value ?? null, urlConfig);
  await replaceReferences(
    tx,
    'PrintDocumentSetting',
    PRINTING_SETTINGS_SETTING_KEY,
    urls.map((url) => ({ fieldName: 'configuration', url })),
    urlConfig,
  );
}

/**
 * Full reconciliation: re-derives every source's rows from current entity
 * state. Used by the backfill tooling and the admin "rebuild references"
 * action; steady-state writes keep rows correct transactionally.
 */
export async function rebuildAllMediaReferences(context: MediaContext, client: PrismaClient = prisma): Promise<{ sources: number; references: number }> {
  let sources = 0;
  await client.$transaction(async (tx) => {
    const products = await tx.product.findMany({ select: { id: true } });
    for (const product of products) {
      await syncProductReferences(tx, product.id, context.urlConfig);
      sources += 1;
    }
    const banners = await tx.ecommerceBanner.findMany({ select: { id: true } });
    for (const banner of banners) {
      await syncBannerReferences(tx, banner.id, context.urlConfig);
      sources += 1;
    }
    const sites = await tx.ecommerceSite.findMany({ select: { id: true } });
    for (const site of sites) {
      await syncSiteReferences(tx, site.id, context.urlConfig);
      sources += 1;
    }
    await syncGeneralSettingsReferences(tx, context.urlConfig);
    sources += 1;
    await syncPrintSettingReferences(tx, context.urlConfig);
    sources += 1;
    const users = await tx.user.findMany({ where: { image: { not: null } }, select: { id: true, image: true } });
    for (const user of users) {
      await replaceReferences(tx, 'User', user.id, [{ fieldName: 'image', url: user.image }], context.urlConfig);
      sources += 1;
    }
  });
  const references = await client.mediaReference.count();
  return { sources, references };
}

export type MediaReferenceLabel = {
  sourceType: string;
  sourceId: string;
  fieldName: string;
  url: string;
  label: string;
  detail: string;
};

const FIELD_LABELS: Record<string, string> = {
  primaryImage: 'Primary image',
  galleryImage: 'Gallery image',
  socialImage: 'Social sharing image',
  imageUrl: 'Image',
  logoUrl: 'Logo',
  dashboardIconUrl: 'Dashboard icon',
  mobileImageUrl: 'Mobile banner image',
  configuration: 'Print document configuration',
  descriptionHtml: 'Description content',
  shortDescriptionHtml: 'Short description content',
  image: 'Profile image',
};

/** Human-readable labels for a batch of references (file details panel). */
export async function labelReferences(
  rows: Array<{ sourceType: string; sourceId: string; fieldName: string; url: string }>,
): Promise<MediaReferenceLabel[]> {
  const products = new Map<string, { title: string | null; baseSku: string }>();
  const variants = new Map<string, { label: string; productId: string }>();
  const attributeValues = new Map<string, { name: string }>();
  const banners = new Map<string, { title: string | null }>();
  const sites = new Map<string, { name: string }>();
  const printSettings = new Map<string, { documentType: string; storeId: string }>();
  const users = new Map<string, { name: string; email: string }>();

  const productIds = [...new Set(rows.filter((r) => r.sourceType === 'Product').map((r) => r.sourceId))];
  const variantIds = [...new Set(rows.filter((r) => r.sourceType === 'ProductVariant').map((r) => r.sourceId))];
  const attributeValueIds = [...new Set(rows.filter((r) => r.sourceType === 'ProductAttributeValue').map((r) => r.sourceId))];
  const bannerIds = [...new Set(rows.filter((r) => r.sourceType === 'EcommerceBanner').map((r) => r.sourceId))];
  const siteIds = [...new Set(rows.filter((r) => r.sourceType === 'EcommerceSite').map((r) => r.sourceId))];
  const printIds = [...new Set(rows.filter((r) => r.sourceType === 'PrintDocumentSetting').map((r) => r.sourceId))];
  const userIds = [...new Set(rows.filter((r) => r.sourceType === 'User').map((r) => r.sourceId))];

  if (productIds.length) {
    for (const p of await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, title: true, baseSku: true } })) {
      products.set(p.id, p);
    }
  }
  if (variantIds.length) {
    for (const v of await prisma.productVariant.findMany({ where: { id: { in: variantIds } }, select: { id: true, label: true, productId: true } })) {
      variants.set(v.id, v);
    }
  }
  const neededProductIds = [...new Set([...variants.values()].map((v) => v.productId).filter((id) => !products.has(id)))];
  if (neededProductIds.length) {
    for (const p of await prisma.product.findMany({ where: { id: { in: neededProductIds } }, select: { id: true, title: true, baseSku: true } })) {
      products.set(p.id, p);
    }
  }
  if (attributeValueIds.length) {
    const values = await prisma.productAttributeValue.findMany({
      where: { id: { in: attributeValueIds } },
      select: { id: true, attributeValue: { select: { value: true, attribute: { select: { name: true } } } }, productAttribute: { select: { productId: true } } },
    });
    for (const value of values) {
      attributeValues.set(value.id, { name: `${value.attributeValue.attribute.name}: ${value.attributeValue.value}` });
      if (!products.has(value.productAttribute.productId)) {
        const product = await prisma.product.findUnique({ where: { id: value.productAttribute.productId }, select: { title: true, baseSku: true } });
        if (product) products.set(value.productAttribute.productId, product);
      }
    }
  }
  if (bannerIds.length) {
    for (const b of await prisma.ecommerceBanner.findMany({ where: { id: { in: bannerIds } }, select: { id: true, title: true } })) {
      banners.set(b.id, b);
    }
  }
  if (siteIds.length) {
    for (const s of await prisma.ecommerceSite.findMany({ where: { id: { in: siteIds } }, select: { id: true, name: true } })) {
      sites.set(s.id, s);
    }
  }
  if (printIds.length) {
    for (const s of await prisma.storePrintDocumentSetting.findMany({ where: { id: { in: printIds } }, select: { id: true, documentType: true, storeId: true } })) {
      printSettings.set(s.id, s);
    }
  }
  if (userIds.length) {
    for (const u of await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })) {
      users.set(u.id, u);
    }
  }

  return rows.map((row) => {
    const field = FIELD_LABELS[row.fieldName] ?? row.fieldName;
    switch (row.sourceType) {
      case 'Product': {
        const p = products.get(row.sourceId);
        return { ...row, label: p ? `Product: ${p.title ?? 'Untitled'}` : 'Product', detail: `${field}${p ? ` · ${p.baseSku}` : ''}` };
      }
      case 'ProductVariant': {
        const v = variants.get(row.sourceId);
        const p = v ? products.get(v.productId) : undefined;
        return { ...row, label: v ? `Variant: ${v.label}` : 'Product variant', detail: `${field}${p ? ` · ${p.title ?? ''}` : ''}` };
      }
      case 'ProductAttributeValue': {
        const a = attributeValues.get(row.sourceId);
        return { ...row, label: a ? `Attribute value: ${a.name}` : 'Attribute value', detail: field };
      }
      case 'EcommerceBanner':
        return { ...row, label: banners.has(row.sourceId) ? `Banner: ${banners.get(row.sourceId)!.title ?? 'Untitled banner'}` : 'Storefront banner', detail: field };
      case 'EcommerceSite':
        return { ...row, label: sites.has(row.sourceId) ? `Site: ${sites.get(row.sourceId)!.name}` : 'Storefront site', detail: field };
      case 'GeneralSettings':
        return { ...row, label: 'Business branding', detail: field };
      case 'PrintDocumentSetting':
        return { ...row, label: 'Print documents', detail: field };
      case 'User': {
        const u = users.get(row.sourceId);
        return { ...row, label: u ? `User: ${u.name}` : 'User', detail: u ? `${field} · ${u.email}` : field };
      }
      default:
        return { ...row, label: row.sourceType, detail: field };
    }
  });
}
