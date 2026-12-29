import 'server-only';

import type { Prisma, PrismaClient } from '@prisma/client';

import { prisma } from '@/lib/db';
import {
  LEGACY_UPLOADS_PREFIX,
  effectiveMediaBase,
  mediaUrlForKey,
  storageKeyFromUrl,
  type MediaUrlConfig,
} from '../domain/keys';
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

export type MediaRenamePair = { assetId: string; oldKey: string; newKey: string };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every stored form a library URL for `key` can take in owner records:
 * the canonical URL (path-only or absolute, per configuration), the legacy
 * `/api/uploads/` form, and the unencoded canonical path. Owner fields are
 * rewritten to the NEW canonical URL regardless of the form they held.
 */
function urlFormsForKey(key: string, urlConfig: MediaUrlConfig): string[] {
  const encoded = key.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  const forms = new Set<string>([
    mediaUrlForKey(key, urlConfig),
    `${LEGACY_UPLOADS_PREFIX}${encoded}`,
    `${effectiveMediaBase(urlConfig)}/${key}`,
  ]);
  const base = effectiveMediaBase(urlConfig);
  if (/^https?:\/\//i.test(base)) {
    try {
      forms.add(`${new URL(base).origin}${LEGACY_UPLOADS_PREFIX}${encoded}`);
    } catch {
      /* malformed configured base — the forms above still apply */
    }
  }
  return [...forms];
}

type UrlReplacement = { from: string; to: string; pattern: RegExp };

/**
 * Boundary-safe matchers: a stored URL is replaced only when it is not part
 * of a longer URL/path (so `/media/photo.png` never corrupts
 * `/media/photo.png.bak`), longest forms first.
 */
function buildReplacements(pairs: Array<{ from: string; to: string }>): UrlReplacement[] {
  const deduped = new Map<string, string>();
  for (const pair of pairs) {
    if (pair.from && pair.from !== pair.to) deduped.set(pair.from, pair.to);
  }
  return [...deduped.entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([from, to]) => ({
      from,
      to,
      pattern: new RegExp(`(?<![A-Za-z0-9._~%\\-/])${escapeRegExp(from)}(?![A-Za-z0-9._~%\\-/])`, 'g'),
    }));
}

function applyReplacements(text: string, replacements: UrlReplacement[]): string {
  let out = text;
  for (const replacement of replacements) out = out.replace(replacement.pattern, replacement.to);
  return out;
}

function replaceUrlsDeep(value: unknown, replacements: UrlReplacement[]): unknown {
  if (typeof value === 'string') return applyReplacements(value, replacements);
  if (Array.isArray(value)) return value.map((item) => replaceUrlsDeep(item, replacements));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replaceUrlsDeep(item, replacements)]),
    );
  }
  return value;
}

/**
 * Rewrites owner records after assets change storage key (rename/move, or a
 * folder rename/move covering many descendants). Aliases keep OLD urls
 * resolving, but they are not a substitute for rewriting: every owner field
 * that held an old URL — product primary/social/gallery/description HTML,
 * variant and attribute-value images, banner desktop/mobile, site logo,
 * general-settings branding, POS print JSON, user profile images and the
 * denormalized stock-item copies — is updated to the NEW canonical URL, and
 * the affected `MediaReference` rows are rebuilt from the rewritten fields
 * by the same `sync*` functions normal writes use.
 *
 * Runs inside the caller's transaction, AFTER the asset rows/aliases are
 * updated, so a failure rolls the whole rename back (the caller compensates
 * the physical move). Owners are discovered from the reference rows, which
 * every entity write maintains; replacement is boundary-safe substring
 * replacement over the owner's URL-bearing fields (deep for JSON settings).
 * Order-line image snapshots are deliberately NOT rewritten: they are
 * historical records and keep resolving through aliases.
 */
export async function rewriteOwnerReferencesForRenames(
  tx: Tx,
  renames: MediaRenamePair[],
  urlConfig: MediaUrlConfig,
): Promise<void> {
  const effective = renames.filter((r) => r.oldKey !== r.newKey);
  if (effective.length === 0) return;

  const pairs: Array<{ from: string; to: string }> = [];
  for (const rename of effective) {
    const newUrl = mediaUrlForKey(rename.newKey, urlConfig);
    const aliases = await tx.mediaAlias.findMany({
      where: { assetId: rename.assetId },
      select: { legacyKey: true },
    });
    const oldKeys = new Set([rename.oldKey, ...aliases.map((a) => a.legacyKey)]);
    for (const key of oldKeys) {
      for (const form of urlFormsForKey(key, urlConfig)) pairs.push({ from: form, to: newUrl });
    }
  }
  const replacements = buildReplacements(pairs);
  if (replacements.length === 0) return;
  const replace = (value: string | null | undefined): string | null | undefined =>
    typeof value === 'string' ? applyReplacements(value, replacements) : value;

  const refs = await tx.mediaReference.findMany({
    where: { assetId: { in: effective.map((r) => r.assetId) } },
    select: { sourceType: true, sourceId: true },
  });
  const byType = new Map<string, Set<string>>();
  for (const ref of refs) {
    const set = byType.get(ref.sourceType) ?? new Set<string>();
    set.add(ref.sourceId);
    byType.set(ref.sourceType, set);
  }

  const productIds = new Set<string>();
  const bannerIds: string[] = [];
  const siteIds: string[] = [];

  for (const productId of byType.get('Product') ?? []) {
    productIds.add(productId);
    const product = await tx.product.findUnique({
      where: { id: productId },
      select: { primaryImage: true, socialImage: true, descriptionHtml: true, shortDescriptionHtml: true },
    });
    if (product) {
      const data = {
        primaryImage: replace(product.primaryImage),
        socialImage: replace(product.socialImage),
        descriptionHtml: replace(product.descriptionHtml),
        shortDescriptionHtml: replace(product.shortDescriptionHtml),
      };
      if (
        data.primaryImage !== product.primaryImage ||
        data.socialImage !== product.socialImage ||
        data.descriptionHtml !== product.descriptionHtml ||
        data.shortDescriptionHtml !== product.shortDescriptionHtml
      ) {
        await tx.product.update({ where: { id: productId }, data });
      }
    }
    const gallery = await tx.productImage.findMany({ where: { productId }, select: { id: true, url: true } });
    for (const image of gallery) {
      const next = replace(image.url);
      if (next !== image.url) await tx.productImage.update({ where: { id: image.id }, data: { url: next as string } });
    }
  }

  for (const variantId of byType.get('ProductVariant') ?? []) {
    const variant = await tx.productVariant.findUnique({
      where: { id: variantId },
      select: { productId: true, imageUrl: true },
    });
    if (!variant) continue;
    const next = replace(variant.imageUrl);
    if (next !== variant.imageUrl) {
      await tx.productVariant.update({ where: { id: variantId }, data: { imageUrl: next } });
    }
    productIds.add(variant.productId);
  }

  for (const valueId of byType.get('ProductAttributeValue') ?? []) {
    const row = await tx.productAttributeValue.findUnique({
      where: { id: valueId },
      select: { imageUrl: true, productAttribute: { select: { productId: true } } },
    });
    if (!row) continue;
    const next = replace(row.imageUrl);
    if (next !== row.imageUrl) {
      await tx.productAttributeValue.update({ where: { id: valueId }, data: { imageUrl: next } });
    }
    productIds.add(row.productAttribute.productId);
  }

  for (const bannerId of byType.get('EcommerceBanner') ?? []) {
    bannerIds.push(bannerId);
    const banner = await tx.ecommerceBanner.findUnique({
      where: { id: bannerId },
      select: { imageUrl: true, mobileImageUrl: true },
    });
    if (banner) {
      const imageUrl = replace(banner.imageUrl) as string;
      const mobileImageUrl = replace(banner.mobileImageUrl);
      if (imageUrl !== banner.imageUrl || mobileImageUrl !== banner.mobileImageUrl) {
        await tx.ecommerceBanner.update({ where: { id: bannerId }, data: { imageUrl, mobileImageUrl } });
      }
    }
  }

  for (const siteId of byType.get('EcommerceSite') ?? []) {
    siteIds.push(siteId);
    const site = await tx.ecommerceSite.findUnique({ where: { id: siteId }, select: { logoUrl: true } });
    if (site) {
      const logoUrl = replace(site.logoUrl);
      if (logoUrl !== site.logoUrl) await tx.ecommerceSite.update({ where: { id: siteId }, data: { logoUrl } });
    }
  }

  for (const userId of byType.get('User') ?? []) {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { image: true } });
    if (!user) continue;
    const image = replace(user.image);
    if (image !== user.image) {
      await tx.user.update({ where: { id: userId }, data: { image } });
      await replaceReferences(tx, 'User', userId, [{ fieldName: 'image', url: image }], urlConfig);
    }
  }

  // JSON settings documents: rewrite every string anywhere in the document
  // (branding fields, nested print-template URLs), not just known fields.
  const rewriteSettingJson = async (key: string): Promise<boolean> => {
    const row = await tx.appSetting.findUnique({ where: { key }, select: { value: true } });
    if (!row) return false;
    const next = replaceUrlsDeep(row.value, replacements);
    if (JSON.stringify(next) === JSON.stringify(row.value)) return false;
    await tx.appSetting.update({ where: { key }, data: { value: next as Prisma.InputJsonValue } });
    return true;
  };
  let touchGeneral = false;
  let touchPrint = false;
  if (byType.has('GeneralSettings')) touchGeneral = await rewriteSettingJson('general');
  if (byType.has('PrintDocumentSetting')) touchPrint = await rewriteSettingJson(PRINTING_SETTINGS_SETTING_KEY);

  // Denormalized stock-item image copies (copied from variant images on
  // variant sync) track the same exact URL strings. Gated on reference rows
  // existing: variant images are always reference-tracked, so a stock copy
  // can only exist alongside rows for the same asset.
  if (refs.length > 0) {
    for (const replacement of replacements) {
      await tx.stockItem.updateMany({
        where: { imageUrl: replacement.from },
        data: { imageUrl: replacement.to },
      });
    }
  }

  // Rebuild reference rows from the rewritten fields — the same syncs every
  // normal entity write runs, so rows and fields can never drift apart.
  for (const productId of productIds) await syncProductReferences(tx, productId, urlConfig);
  for (const bannerId of bannerIds) await syncBannerReferences(tx, bannerId, urlConfig);
  for (const siteId of siteIds) await syncSiteReferences(tx, siteId, urlConfig);
  if (touchGeneral) await syncGeneralSettingsReferences(tx, urlConfig);
  if (touchPrint) await syncPrintSettingReferences(tx, urlConfig);
}

export type MediaReferenceLabel = {
  sourceType: string;
  sourceId: string;
  fieldName: string;
  url: string;
  label: string;
  detail: string;
  /** Dashboard route of the owning record when one exists (product pages). */
  href: string | null;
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
  const attributeValues = new Map<string, { name: string; productId: string }>();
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
      attributeValues.set(value.id, { name: `${value.attributeValue.attribute.name}: ${value.attributeValue.value}`, productId: value.productAttribute.productId });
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
        return { ...row, label: p ? `Product: ${p.title ?? 'Untitled'}` : 'Product', detail: `${field}${p ? ` · ${p.baseSku}` : ''}`, href: `/products/${row.sourceId}` };
      }
      case 'ProductVariant': {
        const v = variants.get(row.sourceId);
        const p = v ? products.get(v.productId) : undefined;
        return { ...row, label: v ? `Variant: ${v.label}` : 'Product variant', detail: `${field}${p ? ` · ${p.title ?? ''}` : ''}`, href: v ? `/products/${v.productId}` : null };
      }
      case 'ProductAttributeValue': {
        const a = attributeValues.get(row.sourceId);
        return { ...row, label: a ? `Attribute value: ${a.name}` : 'Attribute value', detail: field, href: a ? `/products/${a.productId}` : null };
      }
      case 'EcommerceBanner':
        return { ...row, label: banners.has(row.sourceId) ? `Banner: ${banners.get(row.sourceId)!.title ?? 'Untitled banner'}` : 'Storefront banner', detail: field, href: null };
      case 'EcommerceSite':
        return { ...row, label: sites.has(row.sourceId) ? `Site: ${sites.get(row.sourceId)!.name}` : 'Storefront site', detail: field, href: null };
      case 'GeneralSettings':
        return { ...row, label: 'Business branding', detail: field, href: null };
      case 'PrintDocumentSetting':
        return { ...row, label: 'Print documents', detail: field, href: null };
      case 'User': {
        const u = users.get(row.sourceId);
        return { ...row, label: u ? `User: ${u.name}` : 'User', detail: u ? `${field} · ${u.email}` : field, href: null };
      }
      default:
        return { ...row, label: row.sourceType, detail: field, href: null };
    }
  });
}
