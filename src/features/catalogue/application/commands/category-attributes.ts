import 'server-only';
import { prisma } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Management of reusable, category-scoped product attributes ("Material",
 * "Closure", "Sole type", ...). These are the *product attributes* concept:
 * structured, category-specific and filterable — deliberately separate from
 * variant attributes (Attribute model, purchasable axes) and from free-form
 * ProductSpecification label/value rows. Definitions live here; per-product
 * values are written by product-details-sync.ts during product save.
 *
 * Guarded by the existing `catalog.attributes.manage` permission — the same
 * permission that governs the (variant) attribute catalogue.
 */

export type CategoryAttributeDefinitionInput = {
  categoryId: string;
  /** Present = update; absent = create. */
  attributeId?: string | null;
  name: string;
  inputType: 'TEXT' | 'SELECT';
  isFilterable: boolean;
  /** Allowed values for SELECT definitions (replaced wholesale). */
  options?: string[];
};

export async function listCategoryAttributeDefinitions(user: SessionUser, categoryId: string) {
  void user; // callers are permission-checked at the action boundary (products.view / catalog.attributes.manage)
  const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { id: true } });
  if (!category) throw new NotFoundError('Category');
  return prisma.categoryAttribute.findMany({
    where: { categoryId },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      name: true,
      inputType: true,
      isFilterable: true,
      isActive: true,
      position: true,
      options: { select: { id: true, value: true, position: true }, orderBy: { position: 'asc' } },
      _count: { select: { values: true } },
    },
  });
}

export async function upsertCategoryAttributeDefinition(user: SessionUser, input: CategoryAttributeDefinitionInput): Promise<{ id: string }> {
  const name = input.name.trim();
  if (!name) throw new ValidationError('Give the attribute a name.', { name: ['Give the attribute a name.'] });
  const options = (input.options ?? []).map((option) => option.trim()).filter(Boolean);
  if (input.inputType === 'SELECT') {
    if (options.length === 0) throw new ValidationError('A select attribute needs at least one option.', { options: ['A select attribute needs at least one option.'] });
    if (options.length > 50) throw new ValidationError('At most 50 options are allowed.', { options: ['At most 50 options are allowed.'] });
    const lowered = options.map((option) => option.toLowerCase());
    if (new Set(lowered).size !== lowered.length) throw new ValidationError('Options must be unique.', { options: ['Options must be unique.'] });
  }

  try {
    return await withTransaction(async (tx) => {
      const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, name: true, isActive: true } });
      if (!category) throw new NotFoundError('Category');

      if (input.attributeId) {
        const existing = await tx.categoryAttribute.findUnique({ where: { id: input.attributeId }, select: { id: true, categoryId: true, name: true } });
        if (!existing || existing.categoryId !== input.categoryId) throw new NotFoundError('Attribute');
        await tx.categoryAttribute.update({
          where: { id: existing.id },
          data: { name, inputType: input.inputType, isFilterable: input.isFilterable },
        });
        // Options are replaced wholesale; product values keep their stored
        // value string (optionId is set null by the FK when an option goes).
        await tx.categoryAttributeOption.deleteMany({ where: { categoryAttributeId: existing.id } });
        if (input.inputType === 'SELECT' && options.length > 0) {
          await tx.categoryAttributeOption.createMany({
            data: options.map((value, index) => ({ categoryAttributeId: existing.id, value, position: index })),
          });
          // Re-link surviving product values to their (re-created) options.
          const created = await tx.categoryAttributeOption.findMany({ where: { categoryAttributeId: existing.id }, select: { id: true, value: true } });
          for (const option of created) {
            await tx.productCategoryAttribute.updateMany({
              where: { categoryAttributeId: existing.id, value: option.value },
              data: { optionId: option.id },
            });
          }
        }
        await recordActivity(tx, user, {
          module: 'products',
          action: 'CATEGORY_ATTRIBUTE_UPDATED',
          entityType: 'CategoryAttribute',
          entityId: existing.id,
          entityRef: `${category.name} · ${name}`,
          beforeData: { name: existing.name },
          afterData: { name, inputType: input.inputType, isFilterable: input.isFilterable },
        });
        return { id: existing.id };
      }

      const count = await tx.categoryAttribute.count({ where: { categoryId: input.categoryId } });
      const created = await tx.categoryAttribute.create({
        data: {
          categoryId: input.categoryId,
          name,
          inputType: input.inputType,
          isFilterable: input.isFilterable,
          position: count,
          options: input.inputType === 'SELECT' ? { create: options.map((value, index) => ({ value, position: index })) } : undefined,
        },
        select: { id: true },
      });
      await recordActivity(tx, user, {
        module: 'products',
        action: 'CATEGORY_ATTRIBUTE_CREATED',
        entityType: 'CategoryAttribute',
        entityId: created.id,
        entityRef: `${category.name} · ${name}`,
        afterData: { name, inputType: input.inputType, isFilterable: input.isFilterable },
      });
      return created;
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('This category already has an attribute with that name.');
    }
    throw error;
  }
}

export async function setCategoryAttributeActive(user: SessionUser, input: { attributeId: string; isActive: boolean }): Promise<{ id: string }> {
  return withTransaction(async (tx) => {
    const existing = await tx.categoryAttribute.findUnique({ where: { id: input.attributeId }, select: { id: true, name: true, isActive: true } });
    if (!existing) throw new NotFoundError('Attribute');
    await tx.categoryAttribute.update({ where: { id: existing.id }, data: { isActive: input.isActive } });
    await recordActivity(tx, user, {
      module: 'products',
      action: input.isActive ? 'CATEGORY_ATTRIBUTE_RESTORED' : 'CATEGORY_ATTRIBUTE_ARCHIVED',
      entityType: 'CategoryAttribute',
      entityId: existing.id,
      entityRef: existing.name,
      beforeData: { isActive: existing.isActive },
      afterData: { isActive: input.isActive },
    });
    return { id: existing.id };
  });
}

export async function deleteCategoryAttributeDefinition(user: SessionUser, input: { attributeId: string }): Promise<{ id: string }> {
  return withTransaction(async (tx) => {
    const existing = await tx.categoryAttribute.findUnique({
      where: { id: input.attributeId },
      select: { id: true, name: true, _count: { select: { values: true } } },
    });
    if (!existing) throw new NotFoundError('Attribute');
    // Cascade removes the definition's options and every stored product value.
    await tx.categoryAttribute.delete({ where: { id: existing.id } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'CATEGORY_ATTRIBUTE_DELETED',
      entityType: 'CategoryAttribute',
      entityId: existing.id,
      entityRef: existing.name,
      beforeData: { name: existing.name, productValues: existing._count.values },
    });
    return { id: existing.id };
  });
}
