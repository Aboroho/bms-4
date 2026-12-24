import 'server-only';
import { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { buildRichDescription, buildRichShortDescription, MAX_SHORT_DESCRIPTION_LENGTH } from '@/features/catalogue/domain/rich-content';
import { sizeGuideInputSchema } from '@/features/catalogue/domain/size-guide';
import type { CreateProductInput } from '@/features/catalogue/schemas/catalogue.schema';

/**
 * Shared write-path for the "additional product details" fields added with the
 * catalogue improvements: rich description content, customer-facing
 * dimensions, country of origin, warranty, size-guide override and
 * category-scoped product attribute values. Used by both the create and the
 * update command so the two flows can never drift apart.
 */

type ProductDetailsInput = Pick<
  CreateProductInput,
  | 'shortDescription'
  | 'shortDescriptionContent'
  | 'description'
  | 'descriptionContent'
  | 'weightGrams'
  | 'productLengthMm'
  | 'productWidthMm'
  | 'productHeightMm'
  | 'capacityMl'
  | 'strapDropMm'
  | 'countryOfOrigin'
  | 'warrantyMonths'
  | 'warrantyDetails'
  | 'sizeGuideOverride'
>;

/**
 * Builds the Prisma scalar data for the new fields.
 *
 * `mode: 'create'` writes everything (absent → null). `mode: 'update'`
 * honours absent-vs-null semantics: a field present as null clears the stored
 * value, an absent field (undefined) is left untouched — so old clients that
 * never send these fields cannot clobber rich content written by new ones.
 *
 * Rich descriptions: the client sends ONLY the structured editor document;
 * HTML is rendered and sanitized server-side. When a rich document is
 * provided and the caller sent no plain-text description, a plain-text
 * projection is derived into the legacy `description` column so old consumers
 * of that field still show something sensible.
 */
export function buildProductDetailsData(
  input: ProductDetailsInput,
  mode: 'create' | 'update',
): Prisma.ProductUncheckedUpdateInput & { description?: string | null; shortDescription?: string | null } {
  const data: Record<string, unknown> = {};
  const has = (key: keyof ProductDetailsInput) => input[key] !== undefined;

  // Rich description (long).
  const richProvided = input.descriptionContent !== undefined;
  const richCleared = richProvided && input.descriptionContent === null;
  let derivedPlainText: string | null = null;
  if (richProvided && !richCleared) {
    const built = buildRichDescription(input.descriptionContent);
    data.descriptionContent = built.descriptionContent as Prisma.InputJsonValue;
    data.descriptionHtml = built.descriptionHtml;
    derivedPlainText = built.plainText || null;
  } else if (richCleared || mode === 'create') {
    data.descriptionContent = Prisma.DbNull;
    data.descriptionHtml = null;
  }

  // Legacy description string: preserve the existing API contract. An
  // explicitly sent value wins; a missing one falls back to derived plain
  // text when rich content exists; otherwise untouched (update) / null (create).
  if (input.description !== undefined && input.description !== null) {
    data.description = input.description;
  } else if (derivedPlainText !== null) {
    data.description = derivedPlainText;
  } else if (mode === 'create' || input.description === null) {
    data.description = input.description ?? null;
  }

  // Rich short description: same pipeline as the long one, with the existing
  // 400-character plain-text limit. The plain-text projection keeps cards,
  // search and public-API consumers working unchanged.
  const shortRichProvided = input.shortDescriptionContent !== undefined;
  const shortRichCleared = shortRichProvided && input.shortDescriptionContent === null;
  let derivedShortText: string | null = null;
  if (shortRichProvided && !shortRichCleared) {
    const built = buildRichShortDescription(input.shortDescriptionContent);
    data.shortDescriptionContent = built.shortDescriptionContent as Prisma.InputJsonValue;
    data.shortDescriptionHtml = built.shortDescriptionHtml;
    derivedShortText = built.plainText ? built.plainText.slice(0, MAX_SHORT_DESCRIPTION_LENGTH) : null;
  } else if (shortRichCleared || mode === 'create') {
    data.shortDescriptionContent = Prisma.DbNull;
    data.shortDescriptionHtml = null;
  }

  // Legacy short-description string: an explicitly sent value wins; a missing
  // one falls back to the derived plain-text projection; otherwise untouched
  // (update) / null (create) — identical semantics to `description` above.
  if (input.shortDescription !== undefined && input.shortDescription !== null) {
    data.shortDescription = input.shortDescription;
  } else if (derivedShortText !== null) {
    data.shortDescription = derivedShortText;
  } else if (mode === 'create' || input.shortDescription === null) {
    data.shortDescription = input.shortDescription ?? null;
  }

  const numericFields = ['weightGrams', 'productLengthMm', 'productWidthMm', 'productHeightMm', 'capacityMl', 'strapDropMm', 'warrantyMonths'] as const;
  for (const field of numericFields) {
    if (mode === 'create' || has(field)) data[field] = input[field] ?? null;
  }
  const textFields = ['countryOfOrigin', 'warrantyDetails'] as const;
  for (const field of textFields) {
    if (mode === 'create' || has(field)) data[field] = input[field] ?? null;
  }

  // Size-guide override: validated chart shape; null removes the override.
  if (mode === 'create' || has('sizeGuideOverride')) {
    if (input.sizeGuideOverride === null || input.sizeGuideOverride === undefined) {
      data.sizeGuideOverride = Prisma.DbNull;
    } else {
      const parsed = sizeGuideInputSchema.safeParse(input.sizeGuideOverride);
      if (!parsed.success) {
        throw new ValidationError('The size guide is invalid.', { sizeGuideOverride: [parsed.error.issues[0]?.message ?? 'The size guide is invalid.'] });
      }
      data.sizeGuideOverride = {
        title: parsed.data.title ?? null,
        notes: parsed.data.notes ?? null,
        chart: parsed.data.chart,
      } as unknown as Prisma.InputJsonValue;
    }
  }
  return data as Prisma.ProductUncheckedUpdateInput & { description?: string | null; shortDescription?: string | null };
}

export type CategoryAttributeValueInput = { categoryAttributeId: string; value: string | null };

/**
 * Validates and stores a product's values for its category's reusable
 * attributes. Every submitted attribute must be an active definition OF THE
 * PRODUCT'S OWN CATEGORY (another category's attribute can never be set
 * through this product), and SELECT definitions only accept one of their
 * defined options. A null/empty value clears the stored value.
 */
export async function syncProductCategoryAttributes(
  tx: Tx,
  productId: string,
  categoryId: string,
  values: CategoryAttributeValueInput[],
): Promise<void> {
  if (values.length === 0) return;
  const ids = values.map((value) => value.categoryAttributeId);
  if (new Set(ids).size !== ids.length) {
    throw new ValidationError('Each category attribute may only be provided once.');
  }
  const definitions = await tx.categoryAttribute.findMany({
    where: { id: { in: ids }, isActive: true },
    select: { id: true, name: true, categoryId: true, inputType: true, options: { select: { id: true, value: true } } },
  });
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));

  for (const entry of values) {
    const definition = byId.get(entry.categoryAttributeId);
    if (!definition || definition.categoryId !== categoryId) {
      throw new ValidationError('One or more product attributes do not belong to this product category.', {
        categoryAttributes: ['One or more product attributes do not belong to this product category.'],
      });
    }
    const trimmed = (entry.value ?? '').trim();
    if (!trimmed) {
      await tx.productCategoryAttribute.deleteMany({ where: { productId, categoryAttributeId: definition.id } });
      continue;
    }
    if (definition.inputType === 'SELECT') {
      const option = definition.options.find((candidate) => candidate.value === trimmed);
      if (!option) {
        throw new ValidationError(`"${trimmed}" is not an option of ${definition.name}.`, {
          categoryAttributes: [`"${trimmed}" is not an option of ${definition.name}.`],
        });
      }
      await tx.productCategoryAttribute.upsert({
        where: { productId_categoryAttributeId: { productId, categoryAttributeId: definition.id } },
        create: { productId, categoryAttributeId: definition.id, optionId: option.id, value: option.value },
        update: { optionId: option.id, value: option.value },
      });
    } else {
      await tx.productCategoryAttribute.upsert({
        where: { productId_categoryAttributeId: { productId, categoryAttributeId: definition.id } },
        create: { productId, categoryAttributeId: definition.id, optionId: null, value: trimmed.slice(0, 200) },
        update: { optionId: null, value: trimmed.slice(0, 200) },
      });
    }
  }
}

/**
 * When a product moves to a different category its category-attribute values
 * for the old category no longer apply — they are removed rather than left
 * dangling against definitions of a foreign category.
 */
export async function pruneCategoryAttributesForCategory(tx: Tx, productId: string, categoryId: string): Promise<void> {
  await tx.productCategoryAttribute.deleteMany({
    where: { productId, categoryAttribute: { categoryId: { not: categoryId } } },
  });
}
