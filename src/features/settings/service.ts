import 'server-only';

import { prisma } from '@/lib/db';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { saveSettings, type SettingsMap } from '@/lib/settings';
import type { SessionUser } from '@/lib/auth/session';
import { slugify } from '@/features/settings/schemas/settings.schema';

/**
 * Catalogue vocabulary management (categories, brands, attributes).
 *
 * Nothing that products already reference is ever hard-deleted: records are
 * deactivated, because a supplier report or an old order must keep making sense
 * years later. A category with children or products cannot be removed from the
 * picker at all until it is emptied.
 */

export async function listCatalogueSettings() {
  const [categories, brands, attributes] = await Promise.all([
    prisma.category.findMany({
      orderBy: [{ name: 'asc' }],
      select: { id: true, name: true, slug: true, isActive: true, parentId: true, _count: { select: { products: true, children: true } } },
    }),
    prisma.brand.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true, isActive: true, _count: { select: { products: true } } },
    }),
    prisma.attribute.findMany({
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        isActive: true,
        values: { orderBy: { position: 'asc' }, select: { id: true, value: true, isActive: true } },
      },
    }),
  ]);
  return { categories, brands, attributes };
}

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
