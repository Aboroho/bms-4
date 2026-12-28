import 'server-only';
import { prisma } from '@/lib/db';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { saveSettings, type SettingsMap } from '@/lib/settings';
import { withTransaction } from '@/lib/db-utils';
import { getMediaContext } from '@/features/media/server';
import { syncGeneralSettingsReferences } from '@/features/media/server';

import { slugify } from '@/features/settings/schemas/settings.schema';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

export async function createCategory(user: SessionUser, input: { name: string; parentId: string | null; isActive: boolean }) {
  const slug = slugify(input.name);
  if (!slug) throw new ValidationError('That name cannot be used as a category.', { name: ['Use letters or numbers'] });
  if (await prisma.category.findFirst({ where: { slug } })) throw new ConflictError('A category with that name already exists.', { name: 'Duplicate' });
  if (input.parentId) {
    const parent = await prisma.category.findUnique({ where: { id: input.parentId }, select: { id: true } });
    if (!parent) throw new ValidationError('The parent category no longer exists.');
  }
  const category = await prisma.category.create({
    data: { name: input.name, slug, parentId: input.parentId, isActive: input.isActive },
    select: { id: true, name: true },
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'CATEGORY_CREATED',
    entityType: 'Category',
    entityId: category.id,
    entityRef: category.name,
    afterData: { name: input.name, parentId: input.parentId },
  });
  return category;
}

export async function updateCategory(user: SessionUser, input: { id: string; isActive: boolean }) {
  const current = await prisma.category.findUnique({ where: { id: input.id }, select: { id: true, name: true, isActive: true } });
  if (!current) throw new NotFoundError('Category');
  await prisma.category.update({ where: { id: input.id }, data: { isActive: input.isActive } });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  await recordActivity(prisma, user, {
    module: 'settings',
    action: input.isActive ? 'CATEGORY_ACTIVATED' : 'CATEGORY_DEACTIVATED',
    entityType: 'Category',
    entityId: current.id,
    entityRef: current.name,
    beforeData: { isActive: current.isActive },
    afterData: { isActive: input.isActive },
  });
}

export async function createBrand(user: SessionUser, input: { name: string }) {
  const slug = slugify(input.name);
  if (!slug) throw new ValidationError('That name cannot be used as a brand.', { name: ['Use letters or numbers'] });
  if (await prisma.brand.findFirst({ where: { OR: [{ slug }, { name: input.name }] } })) {
    throw new ConflictError('A brand with that name already exists.', { name: 'Duplicate' });
  }
  const brand = await prisma.brand.create({ data: { name: input.name, slug }, select: { id: true, name: true } });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'BRAND_CREATED',
    entityType: 'Brand',
    entityId: brand.id,
    entityRef: brand.name,
  });
  return brand;
}

export async function updateBrand(user: SessionUser, input: { id: string; isActive: boolean }) {
  const current = await prisma.brand.findUnique({ where: { id: input.id }, select: { id: true, name: true, isActive: true } });
  if (!current) throw new NotFoundError('Brand');
  await prisma.brand.update({ where: { id: input.id }, data: { isActive: input.isActive } });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  await recordActivity(prisma, user, {
    module: 'settings',
    action: input.isActive ? 'BRAND_ACTIVATED' : 'BRAND_DEACTIVATED',
    entityType: 'Brand',
    entityId: current.id,
    entityRef: current.name,
    beforeData: { isActive: current.isActive },
    afterData: { isActive: input.isActive },
  });
}

/**
 * Creates an attribute and its values in one transaction. Attributes drive the
 * variant matrix (Colour × Size), so duplicate values would create duplicate
 * variant rows — they are rejected rather than silently merged.
 */
export async function createAttribute(user: SessionUser, input: { name: string; values: string[] }) {
  const slug = slugify(input.name);
  if (!slug) throw new ValidationError('That name cannot be used as an attribute.', { name: ['Use letters or numbers'] });
  if (await prisma.attribute.findFirst({ where: { slug } })) throw new ConflictError('An attribute with that name already exists.', { name: 'Duplicate' });
  const cleaned = firstUnique(input.values.map((value) => value.trim()).filter(Boolean));
  if (cleaned.length === 0) throw new ValidationError('Add at least one value.', { values: ['Add at least one value'] });

  return prisma.$transaction(async (tx) => {
    const attribute = await tx.attribute.create({
      data: {
        name: input.name,
        slug,
        values: { create: cleaned.map((value, index) => ({ value, slug: slugify(value) || `value-${index}`, position: index })) },
      },
      select: { id: true, name: true },
    });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_CREATED',
      entityType: 'Attribute',
      entityId: attribute.id,
      entityRef: attribute.name,
      afterData: { values: cleaned },
    });
    return attribute;
  });
}

export async function addAttributeValue(user: SessionUser, input: { attributeId: string; value: string }) {
  const attribute = await prisma.attribute.findUnique({ where: { id: input.attributeId }, select: { id: true, name: true } });
  if (!attribute) throw new NotFoundError('Attribute');
  const exists = await prisma.attributeValue.findFirst({ where: { attributeId: attribute.id, value: input.value } });
  if (exists) throw new ConflictError('That value already exists on this attribute.', { value: 'Duplicate' });
  const count = await prisma.attributeValue.count({ where: { attributeId: attribute.id } });
  const value = await prisma.attributeValue.create({
    data: { attributeId: attribute.id, value: input.value, slug: slugify(input.value) || `value-${count}`, position: count },
    select: { id: true, value: true },
  });
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'ATTRIBUTE_VALUE_ADDED',
    entityType: 'Attribute',
    entityId: attribute.id,
    entityRef: attribute.name,
    afterData: { value: value.value },
  });
  return value;
}

export async function setAttributeActive(user: SessionUser, input: { id: string; isActive: boolean }) {
  const current = await prisma.attribute.findUnique({ where: { id: input.id }, select: { id: true, name: true, isActive: true } });
  if (!current) throw new NotFoundError('Attribute');
  await prisma.attribute.update({ where: { id: input.id }, data: { isActive: input.isActive } });
  await recordActivity(prisma, user, {
    module: 'settings',
    action: input.isActive ? 'ATTRIBUTE_ACTIVATED' : 'ATTRIBUTE_DEACTIVATED',
    entityType: 'Attribute',
    entityId: current.id,
    entityRef: current.name,
    beforeData: { isActive: current.isActive },
    afterData: { isActive: input.isActive },
  });
}

export async function setAttributeValueActive(user: SessionUser, input: { id: string; isActive: boolean }) {
  const current = await prisma.attributeValue.findUnique({ where: { id: input.id }, select: { id: true, value: true, isActive: true, attributeId: true } });
  if (!current) throw new NotFoundError('Attribute value');
  await prisma.attributeValue.update({ where: { id: input.id }, data: { isActive: input.isActive } });
  await recordActivity(prisma, user, {
    module: 'settings',
    action: input.isActive ? 'ATTRIBUTE_VALUE_ACTIVATED' : 'ATTRIBUTE_VALUE_DEACTIVATED',
    entityType: 'AttributeValue',
    entityId: current.id,
    entityRef: current.value,
    beforeData: { isActive: current.isActive },
    afterData: { isActive: input.isActive },
  });
}

/** Saves general + inventory + finance settings in their three JSON sections. */
export async function saveGeneralSettings(
  user: SessionUser,
  input: {
    general: SettingsMap['general'];
    inventory: SettingsMap['inventory'];
    finance: SettingsMap['finance'];
  },
) {
  const before = await prisma.appSetting.findMany({ where: { key: { in: ['general', 'inventory', 'finance'] } }, select: { key: true } });
  await saveSettings('general', input.general);
  await saveSettings('inventory', input.inventory);
  await saveSettings('finance', input.finance);
  await withTransaction(async (tx) => {
    const mediaContext = await getMediaContext();
    await syncGeneralSettingsReferences(tx, mediaContext.urlConfig);
  });
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'SETTINGS_UPDATED',
    entityType: 'AppSetting',
    entityRef: 'general',
    beforeData: { sections: before.map((row) => row.key) },
    afterData: { sections: ['general', 'inventory', 'finance'], businessName: input.general.businessName },
  });
}

/** Keeps the first occurrence of each value, preserving the typed order. */
function firstUnique(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = value.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* -------------------------------------------------------------------------- */
/* Rename, re-parent, hide/restore and safe permanent delete                  */
/* -------------------------------------------------------------------------- */

/**
 * Renames a category and refreshes its slug.
 *
 * The slug is what the storefront URLs use, but BMS never rewrites product URLs,
 * so a rename is safe: products point at the category id, not the slug.
 */
export async function renameCategory(user: SessionUser, input: { id: string; name: string }) {
  const slug = slugify(input.name);
  if (!slug) throw new ValidationError('That name cannot be used as a category.', { name: ['Use letters or numbers'] });
  return prisma.$transaction(async (tx) => {
    const current = await tx.category.findUnique({ where: { id: input.id }, select: { id: true, name: true, slug: true } });
    if (!current) throw new NotFoundError('Category');
    const clash = await tx.category.findFirst({ where: { slug, NOT: { id: current.id } }, select: { id: true } });
    if (clash) throw new ConflictError('A category with that name already exists.', { name: 'Duplicate' });
    const updated = await tx.category.update({ where: { id: current.id }, data: { name: input.name, slug }, select: { id: true, name: true, slug: true } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'CATEGORY_RENAMED',
      entityType: 'Category',
      entityId: current.id,
      entityRef: updated.name,
      beforeData: { name: current.name, slug: current.slug },
      afterData: { name: updated.name, slug: updated.slug },
    });
    return updated;
  }).then(async (result) => {
    await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
    return result;
  });
}

/**
 * Moves a category under a different parent.
 *
 * The walk up from the *proposed* parent rejects the move when it reaches the
 * category itself, so a cycle can never be created — even if the client sends a
 * stale tree.
 */
export async function setCategoryParent(user: SessionUser, input: { id: string; parentId: string | null }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.category.findUnique({ where: { id: input.id }, select: { id: true, name: true, parentId: true } });
    if (!current) throw new NotFoundError('Category');
    if (input.parentId) {
      if (input.parentId === current.id) throw new ValidationError('A category cannot be its own parent.', { parentId: ['Choose another parent'] });
      let cursor: string | null = input.parentId;
      for (let depth = 0; cursor && depth < 50; depth += 1) {
        const node: { id: string; parentId: string | null } | null = await tx.category.findUnique({ where: { id: cursor }, select: { id: true, parentId: true } });
        if (!node) throw new ValidationError('The parent category no longer exists.', { parentId: ['Choose another parent'] });
        if (node.id === current.id) throw new ValidationError('That move would create a loop in the category tree.', { parentId: ['Choose another parent'] });
        cursor = node.parentId;
      }
    }
    const updated = await tx.category.update({ where: { id: current.id }, data: { parentId: input.parentId }, select: { id: true, name: true } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'CATEGORY_MOVED',
      entityType: 'Category',
      entityId: current.id,
      entityRef: updated.name,
      beforeData: { parentId: current.parentId },
      afterData: { parentId: input.parentId },
    });
    return updated;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return result;
}

/**
 * Permanently deletes a category that is truly unused.
 *
 * The reference counts are re-checked *inside* the transaction immediately before
 * the delete. A count read by the page a minute ago proves nothing; the row could
 * have been attached to a product since. Anything still referenced is refused,
 * never cascaded away.
 */
export async function deleteCategory(user: SessionUser, input: { id: string; confirmName: string }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.category.findUnique({
      where: { id: input.id },
      select: { id: true, name: true, _count: { select: { products: true, children: true } } },
    });
    if (!current) throw new NotFoundError('Category');
    if (current.name !== input.confirmName) {
      throw new ValidationError('The name does not match. Nothing was deleted.', { confirmName: ['Type the category name exactly'] });
    }
    if (current._count.products > 0) {
      throw new ConflictError(`${current._count.products} product(s) still use this category. Move them first, or hide it instead.`);
    }
    if (current._count.children > 0) {
      throw new ConflictError(`${current._count.children} child categor(ies) still sit under this one. Move them first.`);
    }
    await tx.category.delete({ where: { id: current.id } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'CATEGORY_DELETED',
      entityType: 'Category',
      entityId: current.id,
      entityRef: current.name,
      beforeData: { name: current.name },
    });
    return current;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: result.id };
}

export async function renameBrand(user: SessionUser, input: { id: string; name: string }) {
  const slug = slugify(input.name);
  if (!slug) throw new ValidationError('That name cannot be used as a brand.', { name: ['Use letters or numbers'] });
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.brand.findUnique({ where: { id: input.id }, select: { id: true, name: true, slug: true } });
    if (!current) throw new NotFoundError('Brand');
    const clash = await tx.brand.findFirst({ where: { OR: [{ slug }, { name: input.name }], NOT: { id: current.id } }, select: { id: true } });
    if (clash) throw new ConflictError('A brand with that name already exists.', { name: 'Duplicate' });
    const updated = await tx.brand.update({ where: { id: current.id }, data: { name: input.name, slug }, select: { id: true, name: true, slug: true } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'BRAND_RENAMED',
      entityType: 'Brand',
      entityId: current.id,
      entityRef: updated.name,
      beforeData: { name: current.name },
      afterData: { name: updated.name },
    });
    return updated;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return result;
}

/** Deletes an unused brand; a brand with products must be hidden instead. */
export async function deleteBrand(user: SessionUser, input: { id: string; confirmName: string }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.brand.findUnique({ where: { id: input.id }, select: { id: true, name: true, _count: { select: { products: true } } } });
    if (!current) throw new NotFoundError('Brand');
    if (current.name !== input.confirmName) {
      throw new ValidationError('The name does not match. Nothing was deleted.', { confirmName: ['Type the brand name exactly'] });
    }
    if (current._count.products > 0) {
      throw new ConflictError(`${current._count.products} product(s) still use this brand. Move them first, or hide it instead.`);
    }
    await tx.brand.delete({ where: { id: current.id } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'BRAND_DELETED',
      entityType: 'Brand',
      entityId: current.id,
      entityRef: current.name,
    });
    return current;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: result.id };
}

/**
 * Adds a value to an attribute **and** gives it to every product that uses that
 * attribute, in the same transaction.
 *
 * This is the propagation fix: before, a product copied the attribute's values
 * when it was created, so a value added later never reached existing products and
 * the variant matrix silently lacked it. `skipDuplicates` keeps the operation
 * safe when two admins add values at the same time.
 */
export async function addAttributeValueAndPropagate(user: SessionUser, input: { attributeId: string; value: string }) {
  const created = await prisma.$transaction(async (tx) => {
    const attribute = await tx.attribute.findUnique({ where: { id: input.attributeId }, select: { id: true, name: true } });
    if (!attribute) throw new NotFoundError('Attribute');
    const exists = await tx.attributeValue.findFirst({ where: { attributeId: attribute.id, value: input.value } });
    if (exists) throw new ConflictError('That value already exists on this attribute.', { value: 'Duplicate' });
    const count = await tx.attributeValue.count({ where: { attributeId: attribute.id } });
    const value = await tx.attributeValue.create({
      data: { attributeId: attribute.id, value: input.value, slug: slugify(input.value) || `value-${count}`, position: count },
      select: { id: true, value: true },
    });
    const products = await tx.productAttribute.findMany({
      where: { attributeId: attribute.id },
      select: { id: true, values: { select: { attributeValueId: true } } },
    });
    const missing = products.filter((product) => !product.values.some((row) => row.attributeValueId === value.id));
    if (missing.length > 0) {
      await tx.productAttributeValue.createMany({
        data: missing.map((product) => ({ productAttributeId: product.id, attributeValueId: value.id })),
        skipDuplicates: true,
      });
    }
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_VALUE_ADDED',
      entityType: 'Attribute',
      entityId: attribute.id,
      entityRef: attribute.name,
      afterData: { value: value.value, propagatedTo: missing.length },
    });
    return { value, propagatedTo: missing.length };
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return created;
}

/** Re-activating a value makes it available again, and pushes it to products. */
export async function restoreAttributeValue(user: SessionUser, input: { id: string }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.attributeValue.findUnique({
      where: { id: input.id },
      select: { id: true, value: true, attributeId: true, isActive: true },
    });
    if (!current) throw new NotFoundError('Attribute value');
    await tx.attributeValue.update({ where: { id: current.id }, data: { isActive: true } });
    const products = await tx.productAttribute.findMany({
      where: { attributeId: current.attributeId },
      select: { id: true, values: { select: { attributeValueId: true } } },
    });
    const missing = products.filter((product) => !product.values.some((row) => row.attributeValueId === current.id));
    if (missing.length > 0) {
      await tx.productAttributeValue.createMany({
        data: missing.map((product) => ({ productAttributeId: product.id, attributeValueId: current.id })),
        skipDuplicates: true,
      });
    }
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_VALUE_ACTIVATED',
      entityType: 'AttributeValue',
      entityId: current.id,
      entityRef: current.value,
      beforeData: { isActive: current.isActive },
      afterData: { isActive: true, propagatedTo: missing.length },
    });
    return { id: current.id, propagatedTo: missing.length };
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return result;
}

/** Renames an attribute; its product-level image priority is untouched. */
export async function renameAttribute(user: SessionUser, input: { id: string; name: string }) {
  const slug = slugify(input.name);
  if (!slug) throw new ValidationError('That name cannot be used as an attribute.', { name: ['Use letters or numbers'] });
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.attribute.findUnique({ where: { id: input.id }, select: { id: true, name: true, slug: true } });
    if (!current) throw new NotFoundError('Attribute');
    const clash = await tx.attribute.findFirst({ where: { slug, NOT: { id: current.id } }, select: { id: true } });
    if (clash) throw new ConflictError('An attribute with that name already exists.', { name: 'Duplicate' });
    const updated = await tx.attribute.update({ where: { id: current.id }, data: { name: input.name, slug }, select: { id: true, name: true, slug: true } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_RENAMED',
      entityType: 'Attribute',
      entityId: current.id,
      entityRef: updated.name,
      beforeData: { name: current.name },
      afterData: { name: updated.name },
    });
    return updated;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return result;
}

/**
 * Flags whether an attribute can supply variant photos.
 *
 * Only these attributes appear in a product's image-priority list, and only they
 * contribute images during inheritance. Turning the flag off does not delete any
 * stored photo — it just stops it being used — so it can be turned back on.
 */
export async function setAttributeSupportsImages(user: SessionUser, input: { id: string; supportsImages: boolean }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.attribute.findUnique({ where: { id: input.id }, select: { id: true, name: true, supportsImages: true } });
    if (!current) throw new NotFoundError('Attribute');
    await tx.attribute.update({ where: { id: current.id }, data: { supportsImages: input.supportsImages } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_IMAGE_SUPPORT_CHANGED',
      entityType: 'Attribute',
      entityId: current.id,
      entityRef: current.name,
      beforeData: { supportsImages: current.supportsImages },
      afterData: { supportsImages: input.supportsImages },
    });
    return { id: current.id };
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return result;
}

/**
 * Deletes an attribute that no product uses and that has no variant values.
 * Deactivating is the safe route for anything historical; this is only for a
 * mistake that was made a moment ago.
 */
export async function deleteAttribute(user: SessionUser, input: { id: string; confirmName: string }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.attribute.findUnique({
      where: { id: input.id },
      select: {
        id: true,
        name: true,
        values: { select: { id: true, _count: { select: { variants: true, productAttributeValues: true } } } },
        _count: { select: { productAttributes: true } },
      },
    });
    if (!current) throw new NotFoundError('Attribute');
    if (current.name !== input.confirmName) {
      throw new ValidationError('The name does not match. Nothing was deleted.', { confirmName: ['Type the attribute name exactly'] });
    }
    if (current._count.productAttributes > 0) {
      throw new ConflictError(`${current._count.productAttributes} product(s) vary by this attribute. Remove it from them first, or hide it instead.`);
    }
    const usedValues = current.values.filter((value) => value._count.variants > 0 || value._count.productAttributeValues > 0);
    if (usedValues.length > 0) {
      throw new ConflictError('Some values of this attribute are still used by variants. Hide the attribute instead.');
    }
    await tx.attributeValue.deleteMany({ where: { attributeId: current.id } });
    await tx.attribute.delete({ where: { id: current.id } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_DELETED',
      entityType: 'Attribute',
      entityId: current.id,
      entityRef: current.name,
    });
    return current;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: result.id };
}

/** Deletes one unused attribute value; values in use are hidden, not removed. */
/**
 * Permanently deletes an attribute value under the reference rule.
 *
 * Deletion is blocked only when an actual product variant references the value
 * through `ProductVariantAttribute` — those variants would lose a dimension
 * they are built from. The automatically propagated `ProductAttributeValue`
 * option links (the "offered on this product" rows every add/restore pushes
 * out) never block a delete: they are removed together with the value inside
 * this same transaction. Both reference sets are re-read *inside* the
 * transaction immediately before the delete, so a link created a moment ago
 * by another request is still honoured — the page's usage counts are advisory
 * and the server remains authoritative. Confirmation typing and the
 * `catalog.attributes.manage` permission (enforced by the action layer) are
 * unchanged.
 */
export async function deleteAttributeValue(user: SessionUser, input: { id: string; confirmName: string }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.attributeValue.findUnique({
      where: { id: input.id },
      select: { id: true, value: true, _count: { select: { variants: true, productAttributeValues: true } } },
    });
    if (!current) throw new NotFoundError('Attribute value');
    if (current.value !== input.confirmName) {
      throw new ValidationError('The value does not match. Nothing was deleted.', { confirmName: ['Type the value exactly'] });
    }
    // Re-checked here, inside the transaction: only real variant references block.
    const variantReferences = await tx.productVariantAttribute.count({ where: { attributeValueId: current.id } });
    if (variantReferences > 0) {
      throw new ConflictError(`${variantReferences} product variant(s) are built from this value. Hide it instead.`);
    }
    // Propagated option links never block: they go with the value, atomically.
    const removedLinks = await tx.productAttributeValue.deleteMany({ where: { attributeValueId: current.id } });
    await tx.attributeValue.delete({ where: { id: current.id } });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_VALUE_DELETED',
      entityType: 'AttributeValue',
      entityId: current.id,
      entityRef: current.value,
      beforeData: { value: current.value, removedOptionLinks: removedLinks.count },
    });
    return current;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: result.id };
}

/** Renames an attribute value in place; uniqueness within the attribute holds. */
export async function renameAttributeValue(user: SessionUser, input: { id: string; value: string }) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.attributeValue.findUnique({
      where: { id: input.id },
      select: { id: true, value: true, attributeId: true },
    });
    if (!current) throw new NotFoundError('Attribute value');
    if (current.value === input.value) return { id: current.id, value: current.value };
    const duplicate = await tx.attributeValue.findFirst({
      where: { attributeId: current.attributeId, value: input.value, id: { not: current.id } },
      select: { id: true },
    });
    if (duplicate) throw new ConflictError('That value already exists on this attribute.', { value: 'Duplicate' });
    const updated = await tx.attributeValue.update({
      where: { id: current.id },
      data: { value: input.value, slug: slugify(input.value) || undefined },
      select: { id: true, value: true },
    });
    await recordActivity(tx, user, {
      module: 'settings',
      action: 'ATTRIBUTE_VALUE_RENAMED',
      entityType: 'AttributeValue',
      entityId: current.id,
      entityRef: updated.value,
      beforeData: { value: current.value },
      afterData: { value: updated.value },
    });
    return updated;
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return result;
}
