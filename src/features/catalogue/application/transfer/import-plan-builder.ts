import 'server-only';

import { prisma } from '@/lib/db';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { isValidEan13 } from '@/lib/barcode';
import { DEFAULT_VARIANT_LABEL, MAX_IMAGES_PER_PRODUCT, MAX_SKU_LENGTH, MAX_TITLE_LENGTH, MAX_VARIANTS_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { isValidImageUrl, resolveUpload } from '@/lib/storage';
import { existsSync, statSync } from 'node:fs';
import type { ImportOptions, ImportResolution } from '@/features/catalogue/schemas/transfer.schema';
import type { TransferProduct, TransferVariant, TransferWorkbook } from '@/features/catalogue/domain/transfer/transfer-model';
import type { ImportIssue, ImportPlan, PlannedImage, PlannedProduct, PlannedReference, PlannedVariant } from '@/features/catalogue/domain/transfer/import-plan';

/**
 * Turns a parsed workbook into a plan against the current database.
 *
 * Nothing is written. This is where every identity rule the import obeys is
 * decided and explained:
 *
 *  • a supplied database id that already exists is **reused**, never duplicated
 *    and never overwritten — the workbook's values for an existing shared
 *    record are ignored on purpose;
 *  • a supplied id that does not exist **creates** the record, preserving the
 *    supplied id when it is valid and free;
 *  • an id that exists but is the wrong kind of record, or belongs to another
 *    product, is a **conflict** and stops the affected product;
 *  • products are **create-only**: an existing product id means skip, never
 *    update;
 *  • SKUs and barcodes are checked against the whole database before anything
 *    is committed, and a conflict is reported rather than silently rewritten.
 */

export type PlanContext = {
  user: SessionUser;
  /** Workbook images by Images-worksheet row, keyed by image key. */
  embeddedImageKeys: Set<string>;
};

type ResolutionIndex = {
  renamedSku: Map<string, string>;
  regenerateBarcode: Set<string>;
  mappedCategory: Map<string, string>;
  mappedBrand: Map<string, string>;
  mappedAttribute: Map<string, string>;
  mappedAttributeValue: Map<string, string>;
  createCategory: Set<string>;
  createBrand: Set<string>;
  skipProducts: Set<string>;
};

function indexResolutions(resolutions: ImportResolution[]): ResolutionIndex {
  const index: ResolutionIndex = {
    renamedSku: new Map(),
    regenerateBarcode: new Set(),
    mappedCategory: new Map(),
    mappedBrand: new Map(),
    mappedAttribute: new Map(),
    mappedAttributeValue: new Map(),
    createCategory: new Set(),
    createBrand: new Set(),
    skipProducts: new Set(),
  };
  for (const resolution of resolutions) {
    switch (resolution.kind) {
      case 'RENAME_SKU':
        index.renamedSku.set(resolution.productKey, resolution.sku.toUpperCase());
        break;
      case 'REGENERATE_BARCODE':
        index.regenerateBarcode.add(`${resolution.productKey}:${resolution.variantKey ?? ''}`);
        break;
      case 'MAP_CATEGORY':
        index.mappedCategory.set(resolution.productKey, resolution.categoryId);
        break;
      case 'MAP_BRAND':
        index.mappedBrand.set(resolution.productKey, resolution.brandId);
        break;
      case 'MAP_ATTRIBUTE':
        index.mappedAttribute.set(resolution.attributeKey, resolution.attributeId);
        break;
      case 'MAP_ATTRIBUTE_VALUE':
        index.mappedAttributeValue.set(resolution.attributeValueKey, resolution.attributeValueId);
        break;
      case 'CREATE_CATEGORY':
        index.createCategory.add(resolution.categoryKey);
        break;
      case 'CREATE_BRAND':
        index.createBrand.add(resolution.brandKey);
        break;
      case 'SKIP_PRODUCT':
        index.skipProducts.add(resolution.productKey);
        break;
    }
  }
  return index;
}

export async function buildImportPlan(
  workbook: TransferWorkbook,
  options: ImportOptions,
  context: PlanContext,
  structuralIssues: ImportIssue[] = [],
): Promise<ImportPlan> {
  const resolutions = indexResolutions(options.resolutions ?? []);
  const issues: ImportIssue[] = [...structuralIssues];
  const canManageCategories = context.user.isSuperAdmin || can(context.user, 'catalog.categories.manage');
  const canManageBrands = context.user.isSuperAdmin || can(context.user, 'catalog.brands.manage');
  /*
   * Attributes are shared definitions: an import never creates one, so the plan
   * only ever needs to *read* whether the caller may manage them in order to
   * offer the right resolution message. The preview reports the flag itself; the
   * plan does not create anything either way.
   */
  const canEditCosts = context.user.isSuperAdmin || can(context.user, 'costs.edit');

  /* ---- reference data from the target database ------------------------- */
  const [
    existingCategories,
    existingBrands,
    existingAttributes,
    existingAttributeValues,
    existingCategoryFields,
    existingProductsById,
    existingSkus,
    existingBarcodes,
    existingVariantsById,
  ] = await Promise.all([
    prisma.category.findMany({ select: { id: true, name: true, slug: true, parentId: true, isActive: true } }),
    prisma.brand.findMany({ select: { id: true, name: true, slug: true, isActive: true } }),
    prisma.attribute.findMany({ select: { id: true, name: true, slug: true, supportsImages: true, isActive: true } }),
    prisma.attributeValue.findMany({ select: { id: true, attributeId: true, value: true, slug: true, isActive: true } }),
    prisma.categoryAttribute.findMany({ select: { id: true, categoryId: true, name: true, inputType: true, options: { select: { id: true, value: true } } } }),
    workbook.products.some((product) => product.id)
      ? prisma.product.findMany({ where: { id: { in: workbook.products.map((product) => product.id!).filter(Boolean) } }, select: { id: true, title: true, baseSku: true } })
      : Promise.resolve([]),
    loadExistingSkus(workbook),
    loadExistingBarcodes(workbook),
    workbook.variants.some((variant) => variant.id)
      ? prisma.productVariant.findMany({ where: { id: { in: workbook.variants.map((variant) => variant.id!).filter(Boolean) } }, select: { id: true, productId: true, sku: true } })
      : Promise.resolve([]),
  ]);

  const categoryById = new Map(existingCategories.map((category) => [category.id, category]));
  const categoryBySlug = new Map(existingCategories.map((category) => [category.slug.toLowerCase(), category]));
  const brandById = new Map(existingBrands.map((brand) => [brand.id, brand]));
  const brandBySlug = new Map(existingBrands.map((brand) => [brand.slug.toLowerCase(), brand]));
  const brandByName = new Map(existingBrands.map((brand) => [brand.name.toLowerCase(), brand]));
  const attributeById = new Map(existingAttributes.map((attribute) => [attribute.id, attribute]));
  const attributeBySlug = new Map(existingAttributes.map((attribute) => [attribute.slug.toLowerCase(), attribute]));
  const attributeValueById = new Map(existingAttributeValues.map((value) => [value.id, value]));
  const categoryFieldById = new Map(existingCategoryFields.map((field) => [field.id, field]));
  const productById = new Map(existingProductsById.map((product) => [product.id, product]));
  const variantById = new Map(existingVariantsById.map((variant) => [variant.id, variant]));

  /* ---- catalogue definitions declared by the workbook ----------------- */
  const plannedCategories: ImportPlan['categories'] = [];
  const categoryTargetByKey = new Map<string, PlannedReference>();
  const declaredCategoryIds = new Set<string>();

  for (const reference of workbook.categories) {
    const plan = resolveCategoryReference(reference, resolutions, {
      categoryById,
      categoryBySlug,
      declaredCategoryIds,
      canManageCategories,
      candidates: existingCategories.map((category) => ({ id: category.id, label: category.name })),
    });
    const entry = { ...toPlanEntry(plan), key: reference.key, parentKey: reference.parentKey, parentId: reference.parentId, hierarchy: reference.hierarchy };
    plannedCategories.push(entry);
    categoryTargetByKey.set(reference.key, toPlanEntry(plan));
    if (reference.id) declaredCategoryIds.add(reference.id);
    if (plan.message && (plan.action === 'CONFLICT' || plan.action === 'MISSING')) {
      issues.push({ severity: plan.action === 'CONFLICT' ? 'error' : 'warning', productKey: null, code: `CATEGORY_${plan.action}`, message: plan.message, resolution: plan.resolutionFor ?? undefined });
    }
  }

  const plannedBrands: ImportPlan['brands'] = [];
  const brandTargetByKey = new Map<string, PlannedReference>();
  for (const reference of workbook.brands) {
    const plan = resolveBrandReference(reference, resolutions, {
      brandById,
      brandBySlug,
      brandByName,
      canManageBrands,
      candidates: existingBrands.map((brand) => ({ id: brand.id, label: brand.name })),
    });
    plannedBrands.push({ ...toPlanEntry(plan), key: reference.key });
    brandTargetByKey.set(reference.key, toPlanEntry(plan));
    if (plan.message && (plan.action === 'CONFLICT' || plan.action === 'MISSING')) {
      issues.push({ severity: plan.action === 'CONFLICT' ? 'error' : 'warning', productKey: null, code: `BRAND_${plan.action}`, message: plan.message, resolution: plan.resolutionFor ?? undefined });
    }
  }

  const plannedAttributes: ImportPlan['attributes'] = [];
  const attributeTargetByKey = new Map<string, { action: PlannedReference['action']; targetId: string | null; message?: string }>();
  const seenAttributeKeys = new Set<string>();
  for (const reference of workbook.attributes) {
    const key = reference.attributeKey ?? '';
    if (key && seenAttributeKeys.has(key)) continue;
    if (key) seenAttributeKeys.add(key);
    const mapped = resolutions.mappedAttribute.get(key);
    let action: PlannedReference['action'] = 'MISSING';
    let targetId: string | null = null;
    let message: string | undefined;
    if (mapped) {
      const attribute = attributeById.get(mapped);
      if (attribute) {
        action = 'MAP';
        targetId = attribute.id;
      } else {
        action = 'CONFLICT';
        message = `The attribute chosen for “${reference.attributeName}” no longer exists.`;
      }
    } else if (reference.attributeId && attributeById.has(reference.attributeId)) {
      action = 'REUSE';
      targetId = reference.attributeId;
    } else if (reference.attributeSlug && attributeBySlug.has(reference.attributeSlug.toLowerCase())) {
      action = 'REUSE';
      targetId = attributeBySlug.get(reference.attributeSlug.toLowerCase())!.id;
    } else {
      action = 'MISSING';
      message = `The attribute “${reference.attributeName}” does not exist in this database. Attributes are shared definitions — map it to an existing attribute, or create it from Catalogue settings.`;
    }
    if (key) attributeTargetByKey.set(key, { action, targetId, message });
    plannedAttributes.push({ key, sourceId: reference.attributeId, name: reference.attributeName, action, targetId, message });
    if (action === 'MISSING' || action === 'CONFLICT') {
      issues.push({
        severity: action === 'CONFLICT' ? 'error' : 'warning',
        productKey: null,
        code: `ATTRIBUTE_${action}`,
        message: message ?? '',
        resolution: key
          ? { kind: 'MAP_ATTRIBUTE', label: `Choose an existing attribute for “${reference.attributeName}”`, targetKey: key, choices: existingAttributes.map((attribute) => ({ id: attribute.id, label: attribute.name })) }
          : undefined,
      });
    }
  }

  const plannedAttributeValues: ImportPlan['attributeValues'] = [];
  const attributeValueTargetByKey = new Map<string, { action: PlannedReference['action']; targetId: string | null; attributeId: string | null; message?: string }>();
  for (const reference of workbook.attributes) {
    if (!reference.attributeValueId && !reference.attributeValue) continue;
    const key = reference.attributeValueKey;
    const mapped = resolutions.mappedAttributeValue.get(key);
    const attributeTarget = reference.attributeKey ? attributeTargetByKey.get(reference.attributeKey) : undefined;
    const resolvedAttributeId = attributeTarget?.targetId ?? null;
    let action: PlannedReference['action'] = 'MISSING';
    let targetId: string | null = null;
    let message: string | undefined;

    if (mapped) {
      const value = attributeValueById.get(mapped);
      if (value) {
        action = 'MAP';
        targetId = value.id;
      } else {
        action = 'CONFLICT';
        message = `The attribute value chosen for “${reference.attributeValue}” no longer exists.`;
      }
    } else if (reference.attributeValueId && attributeValueById.has(reference.attributeValueId)) {
      const value = attributeValueById.get(reference.attributeValueId)!;
      // The id exists — but it must belong to the resolved attribute, or the
      // workbook is describing a different definition than this database has.
      if (resolvedAttributeId && value.attributeId !== resolvedAttributeId) {
        action = 'CONFLICT';
        message = `Attribute value “${reference.attributeValue}” exists but belongs to a different attribute in this database.`;
      } else {
        action = 'REUSE';
        targetId = value.id;
      }
    } else if (resolvedAttributeId) {
      const byValue = existingAttributeValues.find(
        (value) => value.attributeId === resolvedAttributeId && value.value.toLowerCase() === reference.attributeValue.toLowerCase(),
      );
      if (byValue) {
        action = 'REUSE';
        targetId = byValue.id;
      } else {
        action = 'MISSING';
        message = `The attribute value “${reference.attributeValue}” does not exist on its attribute in this database.`;
      }
    } else {
      action = 'MISSING';
      message = `The attribute value “${reference.attributeValue}” cannot be resolved because its attribute is not resolved.`;
    }

    if (key) attributeValueTargetByKey.set(key, { action, targetId, attributeId: resolvedAttributeId, message });
    plannedAttributeValues.push({ key, sourceId: reference.attributeValueId, attributeKey: reference.attributeKey, value: reference.attributeValue, action, targetId, message });
    if (action === 'MISSING' || action === 'CONFLICT') {
      issues.push({
        severity: action === 'CONFLICT' ? 'error' : 'warning',
        productKey: null,
        code: `ATTRIBUTE_VALUE_${action}`,
        message: message ?? '',
        resolution: key && resolvedAttributeId
          ? {
              kind: 'MAP_ATTRIBUTE_VALUE',
              label: `Choose an existing value for “${reference.attributeValue}”`,
              targetKey: key,
              choices: existingAttributeValues.filter((value) => value.attributeId === resolvedAttributeId).map((value) => ({ id: value.id, label: value.value })),
            }
          : undefined,
      });
    }
  }

  /* ---- per-product plan ------------------------------------------------ */
  const plannedProducts: PlannedProduct[] = [];
  const seenWorkbookSkus = new Map<string, string>(); // sku -> productKey
  const seenWorkbookBarcodes = new Map<string, string>();
  const includeKeys = options.includeProductKeys && options.includeProductKeys.length > 0 ? new Set(options.includeProductKeys) : null;

  for (const product of workbook.products) {
    const productIssues: ImportIssue[] = [];
    const add = (issue: Omit<ImportIssue, 'productKey'>) => {
      productIssues.push({ ...issue, productKey: product.key });
      issues.push({ ...issue, productKey: product.key });
    };

    const title = product.title.trim();
    const requestedSku = (resolutions.renamedSku.get(product.key) ?? product.baseSku).trim().toUpperCase();
    const baseSku = requestedSku;
    let outcome: PlannedProduct['outcome'] = 'IMPORT';
    let reason: string | null = null;

    const block = (message: string, code: string, resolution?: ImportIssue['resolution']) => {
      if (outcome === 'IMPORT') {
        outcome = 'BLOCKED';
        reason = message;
      }
      add({ severity: 'error', code, message, resolution });
    };

    /* -- requested skip --------------------------------------------------- */
    if (resolutions.skipProducts.has(product.key) || (includeKeys && !includeKeys.has(product.key))) {
      plannedProducts.push({
        key: product.key,
        sourceId: product.id,
        title,
        baseSku,
        productType: product.productType,
        outcome: 'SKIP_REQUESTED',
        reason: resolutions.skipProducts.has(product.key) ? 'You chose to skip this product.' : 'Not selected for import.',
        category: { action: 'REUSE', targetId: null, sourceId: product.categoryId, name: product.categoryName ?? '', slug: '' },
        brand: null,
        variants: [],
        imageCount: 0,
        specificationCount: 0,
        tagCount: 0,
        categoryAttributeCount: 0,
        issues: productIssues,
      });
      continue;
    }

    /* -- create-only idempotency ----------------------------------------- */
    if (product.id && productById.has(product.id)) {
      plannedProducts.push({
        key: product.key,
        sourceId: product.id,
        title,
        baseSku,
        productType: product.productType,
        outcome: 'SKIP_EXISTS',
        reason: `A product with this id already exists here (“${productById.get(product.id)!.title}”). Import never updates an existing product.`,
        category: { action: 'REUSE', targetId: product.categoryId, sourceId: product.categoryId, name: product.categoryName ?? '', slug: '' },
        brand: null,
        variants: [],
        imageCount: 0,
        specificationCount: 0,
        tagCount: 0,
        categoryAttributeCount: 0,
        issues: [{ severity: 'info', productKey: product.key, code: 'PRODUCT_EXISTS', message: `Skipped: “${productById.get(product.id)!.title}” already exists with this id.` }],
      });
      issues.push({ severity: 'info', productKey: product.key, code: 'PRODUCT_EXISTS', message: `Skipped: a product with this id already exists here (“${productById.get(product.id)!.title}”).` });
      continue;
    }

    /* -- basic field validation ------------------------------------------ */
    if (title.length < 2) block('The product title is missing or too short.', 'TITLE_INVALID');
    if (title.length > MAX_TITLE_LENGTH) block(`The title is longer than ${MAX_TITLE_LENGTH} characters.`, 'TITLE_TOO_LONG');
    if (baseSku.length < 2) block('The base SKU is missing or too short.', 'SKU_INVALID');
    if (baseSku.length > MAX_SKU_LENGTH) block(`The base SKU is longer than ${MAX_SKU_LENGTH} characters.`, 'SKU_TOO_LONG');
    if (baseSku && !/^[A-Za-z0-9._-]+$/.test(baseSku)) block('The base SKU may only contain letters, numbers, dot, dash or underscore.', 'SKU_CHARACTERS');
    if (product.productType !== 'REGULAR' && product.productType !== 'VARIANT') {
      block('The product type must be REGULAR or VARIANT.', 'PRODUCT_TYPE_INVALID');
    }
    const sellingPrice = Number(product.sellingPrice);
    if (!product.sellingPrice || !Number.isFinite(sellingPrice) || sellingPrice < 0) {
      block('The selling price is missing or is not a valid amount.', 'PRICE_INVALID');
    }
    if (product.discountPrice !== null && product.discountPrice !== '') {
      const discount = Number(product.discountPrice);
      if (!Number.isFinite(discount) || discount < 0) block('The discount price is not a valid amount.', 'DISCOUNT_INVALID');
      else if (Number.isFinite(sellingPrice) && discount >= sellingPrice) block('The discount price must be lower than the selling price.', 'DISCOUNT_NOT_LOWER');
    }
    if (product.currentCost !== null && product.currentCost !== '') {
      const cost = Number(product.currentCost);
      if (!Number.isFinite(cost) || cost < 0) block('The current cost is not a valid amount.', 'COST_INVALID');
      else if (!canEditCosts) {
        add({ severity: 'warning', code: 'COST_IGNORED', message: 'You do not have the “Edit current cost” permission, so the cost in this workbook will not be imported.' });
      }
    }
    if (product.status === 'ARCHIVED') {
      add({ severity: 'warning', code: 'STATUS_ARCHIVED', message: 'This product is archived in the workbook. Archived products are imported as inactive and can be archived afterwards.' });
    }

    /* -- SKU uniqueness across the whole database ------------------------ */
    if (baseSku) {
      const conflict = existingSkus.get(baseSku.toUpperCase());
      if (conflict) {
        block(`The SKU “${baseSku}” is already used by ${conflict}.`, 'SKU_CONFLICT', {
          kind: 'RENAME_SKU',
          label: `Choose a different SKU for “${title || product.key}”`,
          targetKey: product.key,
          suggested: suggestSku(baseSku, existingSkus, seenWorkbookSkus),
        });
      } else if (seenWorkbookSkus.has(baseSku.toUpperCase())) {
        block(`The SKU “${baseSku}” appears more than once in this workbook (also used by ${seenWorkbookSkus.get(baseSku.toUpperCase())}).`, 'SKU_DUPLICATE_IN_FILE', {
          kind: 'RENAME_SKU',
          label: `Choose a different SKU for “${title || product.key}”`,
          targetKey: product.key,
          suggested: suggestSku(baseSku, existingSkus, seenWorkbookSkus),
        });
      } else {
        seenWorkbookSkus.set(baseSku.toUpperCase(), product.key);
      }
    }

    /* -- product-level barcode (products without variants) --------------- */
    const productVariants = workbook.variants.filter((variant) => belongsToProduct(variant, product));
    if (product.barcode) {
      const regenerate = resolutions.regenerateBarcode.has(`${product.key}:`);
      if (!isValidEan13(product.barcode)) {
        if (regenerate) add({ severity: 'info', code: 'BARCODE_REGENERATED', message: 'A new barcode will be generated.' });
        else block(`The barcode “${product.barcode}” is not a valid EAN-13.`, 'BARCODE_INVALID', {
          kind: 'REGENERATE_BARCODE',
          label: 'Generate a new barcode instead',
          targetKey: `${product.key}:`,
        });
      } else if (existingBarcodes.has(product.barcode) || seenWorkbookBarcodes.has(product.barcode)) {
        if (regenerate) add({ severity: 'info', code: 'BARCODE_REGENERATED', message: 'A new barcode will be generated.' });
        else block(`The barcode “${product.barcode}” is already used by another item.`, 'BARCODE_CONFLICT', {
          kind: 'REGENERATE_BARCODE',
          label: 'Generate a new barcode instead',
          targetKey: `${product.key}:`,
        });
      } else {
        seenWorkbookBarcodes.set(product.barcode, product.key);
      }
    }

    /* -- category -------------------------------------------------------- */
    const category = resolveProductCategory(product, resolutions, { categoryById, categoryBySlug, categoryTargetByKey, canManageCategories });
    if (category.message && (category.action === 'MISSING' || category.action === 'CONFLICT')) {
      block(category.message, `CATEGORY_${category.action}`, category.resolutionFor ?? undefined);
    }

    /* -- brand ----------------------------------------------------------- */
    let brand: PlannedReference | null = null;
    if (product.brandId || product.brandKey || product.brandName) {
      brand = resolveProductBrand(product, resolutions, { brandById, brandBySlug, brandByName, brandTargetByKey, canManageBrands });
      if (brand.message && (brand.action === 'MISSING' || brand.action === 'CONFLICT')) {
        block(brand.message, `BRAND_${brand.action}`, brand.resolutionFor ?? undefined);
      }
    }

    /* -- attributes and category attributes ------------------------------ */
    const productAttributeRows = workbook.productAttributes.filter((row) => belongsToProduct(row, product));
    const attributeIds: string[] = [];
    const attributePriorities: Record<string, number> = {};
    const attributeImages: Record<string, string> = {};
    let attributeProblem = false;
    for (const row of productAttributeRows) {
      const attributeKey = row.attributeKey;
      const attributeTarget = attributeKey ? attributeTargetByKey.get(attributeKey) : undefined;
      const attributeId = attributeTarget?.targetId ?? (row.attributeId && attributeById.has(row.attributeId) ? row.attributeId : null);
      if (!attributeId) {
        attributeProblem = true;
        block(`The attribute “${row.attributeName ?? row.attributeId ?? 'unknown'}” could not be resolved to an existing attribute in this database.`, 'ATTRIBUTE_UNRESOLVED',
          attributeKey
            ? { kind: 'MAP_ATTRIBUTE', label: `Choose an existing attribute for “${row.attributeName ?? attributeKey}”`, targetKey: attributeKey, choices: existingAttributes.map((attribute) => ({ id: attribute.id, label: attribute.name })) }
            : undefined);
        continue;
      }
      if (!attributeIds.includes(attributeId)) attributeIds.push(attributeId);
      attributePriorities[attributeId] = row.imagePriority;
      if (row.attributeValueId || row.attributeValueKey) {
        const valueKey = row.attributeValueKey;
        const valueTarget = valueKey ? attributeValueTargetByKey.get(valueKey) : undefined;
        const resolvedValueId =
          valueTarget?.targetId ??
          (row.attributeValueId && attributeValueById.has(row.attributeValueId) ? row.attributeValueId : null) ??
          findAttributeValueByName(existingAttributeValues, attributeId, row.attributeValue);
        if (!resolvedValueId) {
          attributeProblem = true;
          block(`The attribute value “${row.attributeValue ?? row.attributeValueId ?? 'unknown'}” could not be resolved on its attribute.`, 'ATTRIBUTE_VALUE_UNRESOLVED',
            valueKey
              ? {
                  kind: 'MAP_ATTRIBUTE_VALUE',
                  label: `Choose an existing value for “${row.attributeValue ?? valueKey}”`,
                  targetKey: valueKey,
                  choices: existingAttributeValues.filter((value) => value.attributeId === attributeId).map((value) => ({ id: value.id, label: value.value })),
                }
              : undefined);
          continue;
        }
        if (row.valueImageUrl) attributeImages[resolvedValueId] = row.valueImageUrl;
      }
    }
    if (attributeIds.length > 5) block('A product may use at most 5 variant attributes.', 'TOO_MANY_ATTRIBUTES');

    const categoryAttributeRows = workbook.categoryAttributes.filter((row) => belongsToProduct(row, product));
    for (const row of categoryAttributeRows) {
      const fieldId = row.categoryAttributeId;
      const field = fieldId ? categoryFieldById.get(fieldId) : undefined;
      if (!field) {
        block(
          `The category field “${row.name ?? fieldId ?? 'unknown'}” does not exist in this database. Category fields are shared definitions — create it in Catalogue settings first, or remove the value from the workbook.`,
          'CATEGORY_FIELD_MISSING',
        );
        continue;
      }
      const resolvedCategoryId = category.targetId;
      if (resolvedCategoryId && field.categoryId !== resolvedCategoryId) {
        block(`The category field “${field.name}” belongs to a different category than the product's.`, 'CATEGORY_FIELD_WRONG_CATEGORY');
        continue;
      }
      if (field.inputType === 'SELECT') {
        const optionOk =
          (row.optionId && field.options.some((option) => option.id === row.optionId)) ||
          (row.optionValue && field.options.some((option) => option.value.toLowerCase() === row.optionValue!.toLowerCase()));
        if (!optionOk) {
          block(
            `“${row.optionValue ?? row.value}” is not one of the options for the category field “${field.name}”. Options: ${field.options.map((option) => option.value).join(', ') || 'none defined'}.`,
            'CATEGORY_FIELD_OPTION_INVALID',
          );
        }
      }
    }

    /* -- variants -------------------------------------------------------- */
    const plannedVariants: PlannedVariant[] = [];
    if (productVariants.length > MAX_VARIANTS_PER_PRODUCT) {
      block(`A product may not have more than ${MAX_VARIANTS_PER_PRODUCT} variants.`, 'TOO_MANY_VARIANTS');
    }
    if (product.productType === 'VARIANT' && productVariants.length === 0) {
      block('A VARIANT product must declare at least one variant on the Variants worksheet.', 'VARIANTS_MISSING');
    }
    if (product.productType === 'REGULAR' && productVariants.length > 0) {
      block('A REGULAR product may not have variant rows.', 'VARIANTS_ON_REGULAR');
    }

    const usedVariantSkus = new Set<string>();
    for (const variant of productVariants) {
      const variantPlan = planVariant({
        variant,
        variantAttributes: workbook.variantAttributes,
        product,
        productIdInTarget: product.id,
        baseSku,
        attributeIds,
        attributeTargetByKey,
        attributeValueTargetByKey,
        attributeValueById,
        existingVariantsById: variantById,
        existingSkus,
        existingBarcodes,
        seenWorkbookBarcodes,
        usedVariantSkus,
        resolutions,
        canEditCosts,
      });
      plannedVariants.push(variantPlan.plan);
      for (const issue of variantPlan.issues) add(issue);
      if (variantPlan.plan.action !== 'CREATE' && outcome === 'IMPORT') {
        outcome = 'BLOCKED';
        reason = variantPlan.plan.reason;
      }
    }

    /* -- images ---------------------------------------------------------- */
    const imageRows = workbook.images.filter((image) => belongsToProduct(image, product));
    if (imageRows.length > MAX_IMAGES_PER_PRODUCT + 4) {
      // Primary + social can sit outside the gallery allowance.
      block(`A product may have at most ${MAX_IMAGES_PER_PRODUCT} gallery images.`, 'TOO_MANY_IMAGES');
    }
    const galleryCount = imageRows.filter((image) => image.role === 'GALLERY').length;
    if (galleryCount > MAX_IMAGES_PER_PRODUCT) {
      block(`A product may have at most ${MAX_IMAGES_PER_PRODUCT} gallery images (this one has ${galleryCount}).`, 'TOO_MANY_IMAGES');
    }

    /* -- descriptions ---------------------------------------------------- */
    for (const [field, value] of [['short description', product.shortDescriptionContent], ['description', product.descriptionContent]] as const) {
      if (!value) continue;
      try {
        const parsed = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
      } catch {
        block(`The ${field} rich-text column does not contain valid JSON.`, 'RICH_TEXT_INVALID');
      }
    }
    if (product.sizeGuideOverride) {
      try {
        const parsed = JSON.parse(product.sizeGuideOverride);
        if (!parsed || typeof parsed !== 'object' || !(parsed as { chart?: unknown }).chart) throw new Error('no chart');
      } catch {
        block('The size guide override column does not contain a valid size guide.', 'SIZE_GUIDE_INVALID');
      }
    }

    if (attributeProblem && outcome === 'IMPORT') {
      outcome = 'BLOCKED';
      reason = 'One or more attribute definitions could not be resolved.';
    }

    plannedProducts.push({
      key: product.key,
      sourceId: product.id,
      title,
      baseSku,
      productType: product.productType,
      outcome,
      reason,
      category,
      brand,
      variants: plannedVariants,
      imageCount: imageRows.length,
      specificationCount: workbook.specifications.filter((row) => belongsToProduct(row, product)).length,
      tagCount: workbook.tags.filter((row) => belongsToProduct(row, product)).length,
      categoryAttributeCount: categoryAttributeRows.length,
      issues: productIssues,
    });
  }

  /* -- images ------------------------------------------------------------- */
  /*
   * A `/api/uploads/...` URL names a file in *this* application's own upload
   * directory. Whether it can be carried over therefore depends on whether that
   * file is really here — not on whether the workbook embedded a copy of it.
   * Re-importing a workbook exported from the same system keeps its images
   * without any binary in the file; a workbook from another installation does
   * not have them, and that is reported rather than silently dropped or
   * replaced by some other picture. The path check itself goes through
   * `resolveUpload`, which refuses traversal and absolute paths.
   */
  const localUploadExists = (url: string): boolean => {
    const relative = url.startsWith('/media/') ? url.slice('/media/'.length) : url.slice('/api/uploads/'.length);
    const resolved = resolveUpload(relative);
    if (!resolved) return false;
    try {
      return existsSync(resolved) && statSync(resolved).isFile();
    } catch {
      return false;
    }
  };

  const plannedImages: PlannedImage[] = workbook.images.map((image) => {
    const embedded = context.embeddedImageKeys.has(image.key);
    const url = image.url.trim();
    const internal = url.startsWith('/api/uploads/') || url.startsWith('/media/');
    let problem: string | null = null;
    if (!url && !embedded) problem = 'This image row has neither a URL nor an embedded image.';
    else if (!embedded && !internal && !isValidImageUrl(url)) problem = 'The image URL is not an http(s) or uploaded-image URL and will not be imported.';
    else if (!embedded && internal && url.startsWith('/api/uploads/') && !localUploadExists(url)) problem = 'The image is stored on the exporting system and was not embedded in this workbook, so it cannot be carried over.';

    return {
      key: image.key,
      productKey: image.productKey,
      role: image.role,
      url,
      embedded,
      willUpload: embedded,
      alt: image.alt,
      variantKey: image.variantKey,
      attributeValueId: image.attributeValueId,
      position: image.position,
      problem,
    };
  });

  for (const image of plannedImages) {
    if (!image.problem) continue;
    issues.push({
      severity: 'warning',
      productKey: image.productKey,
      code: 'IMAGE_NOT_CARRIED_OVER',
      message: `${image.role.toLowerCase().replace('_', ' ')} image: ${image.problem}`,
    });
  }

  /* -- category fields declared by the workbook -------------------------- */
  const plannedCategoryFields: ImportPlan['categoryFields'] = [];
  const seenFieldKeys = new Set<string>();
  for (const field of workbook.categoryFields) {
    if (field.fieldKey && seenFieldKeys.has(field.fieldKey)) {
      const existing = plannedCategoryFields.find((entry) => entry.key === field.fieldKey);
      if (existing && field.optionValue) {
        existing.options.push({ key: field.optionKey, sourceId: field.optionId, value: field.optionValue, targetId: resolveOptionId(existing.targetId, field.optionId, field.optionValue, categoryFieldById) });
      }
      continue;
    }
    if (field.fieldKey) seenFieldKeys.add(field.fieldKey);
    const existing = field.categoryAttributeId ? categoryFieldById.get(field.categoryAttributeId) : undefined;
    const byName = existingCategoryFields.find(
      (candidate) => candidate.name.toLowerCase() === field.name.toLowerCase() && (!field.categoryId || candidate.categoryId === field.categoryId),
    );
    let action: PlannedReference['action'];
    let targetId: string | null = null;
    let message: string | undefined;
    if (existing) {
      action = 'REUSE';
      targetId = existing.id;
    } else if (byName) {
      action = 'REUSE';
      targetId = byName.id;
    } else {
      action = 'MISSING';
      message = `The category field “${field.name}” does not exist in this database. Category fields are shared definitions — create it in Catalogue settings before importing products that use it.`;
    }
    plannedCategoryFields.push({
      key: field.fieldKey,
      sourceId: field.categoryAttributeId,
      name: field.name,
      categoryId: field.categoryId,
      action,
      targetId,
      options: field.optionValue
        ? [{ key: field.optionKey, sourceId: field.optionId, value: field.optionValue, targetId: resolveOptionId(targetId, field.optionId, field.optionValue, categoryFieldById) }]
        : [],
      message,
    });
  }

  const summary = {
    total: plannedProducts.length,
    toImport: plannedProducts.filter((product) => product.outcome === 'IMPORT').length,
    skippedExisting: plannedProducts.filter((product) => product.outcome === 'SKIP_EXISTS').length,
    skippedRequested: plannedProducts.filter((product) => product.outcome === 'SKIP_REQUESTED').length,
    blocked: plannedProducts.filter((product) => product.outcome === 'BLOCKED').length,
    errors: issues.filter((issue) => issue.severity === 'error').length,
    warnings: issues.filter((issue) => issue.severity === 'warning').length,
    categoriesToCreate: plannedCategories.filter((category) => category.action === 'CREATE').length,
    brandsToCreate: plannedBrands.filter((brand) => brand.action === 'CREATE').length,
    imagesToUpload: plannedImages.filter((image) => image.willUpload).length,
    imagesWithProblems: plannedImages.filter((image) => image.problem).length,
  };

  return {
    products: plannedProducts,
    images: plannedImages,
    issues,
    categories: plannedCategories.map((category) => ({
      action: category.action,
      targetId: category.targetId,
      sourceId: category.sourceId,
      name: category.name,
      slug: category.slug,
      key: category.key,
      parentKey: category.parentKey,
      parentId: category.parentId,
      hierarchy: category.hierarchy,
      requiresPermission: category.requiresPermission,
      message: category.message,
      resolutionFor: category.resolutionFor,
    })),
    brands: plannedBrands.map((brand) => ({
      action: brand.action,
      targetId: brand.targetId,
      sourceId: brand.sourceId,
      name: brand.name,
      slug: brand.slug,
      key: brand.key,
      requiresPermission: brand.requiresPermission,
      message: brand.message,
      resolutionFor: brand.resolutionFor,
    })),
    attributes: plannedAttributes,
    attributeValues: plannedAttributeValues,
    categoryFields: plannedCategoryFields,
    summary,
  };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * What a reference resolver returns: the plan entry itself, plus the resolution
 * offered to the user. The two are returned together but stored separately — the
 * resolution must survive into the plan entry as `resolutionFor` so the preview
 * UI can render the control next to the reference it belongs to.
 */
type ReferencePlan = PlannedReference & { resolutionFor?: ImportIssue['resolution'] };

/** Splits a resolver result into the stored plan entry and its resolution. */
function toPlanEntry(plan: ReferencePlan): PlannedReference {
  const { resolutionFor, ...rest } = plan;
  return resolutionFor ? { ...rest, resolutionFor } : { ...rest };
}

function resolveCategoryReference(
  reference: TransferWorkbook['categories'][number],
  resolutions: ResolutionIndex,
  context: {
    categoryById: Map<string, { id: string; name: string; slug: string }>;
    categoryBySlug: Map<string, { id: string; name: string; slug: string }>;
    declaredCategoryIds: Set<string>;
    canManageCategories: boolean;
    candidates: Array<{ id: string; label: string }>;
  },
): ReferencePlan {
  const base = { sourceId: reference.id, name: reference.name, slug: reference.slug || slugifyProductTitle(reference.name) };
  if (reference.id && context.categoryById.has(reference.id)) {
    const existing = context.categoryById.get(reference.id)!;
    // Reuse only: the workbook's values for an existing category are ignored.
    return { ...base, action: 'REUSE', targetId: existing.id, name: existing.name, slug: existing.slug };
  }
  const bySlug = reference.slug ? context.categoryBySlug.get(reference.slug.toLowerCase()) : undefined;
  if (bySlug) return { ...base, action: 'REUSE', targetId: bySlug.id, name: bySlug.name, slug: bySlug.slug };
  if (!context.canManageCategories) {
    return {
      ...base,
      action: 'MISSING',
      targetId: null,
      requiresPermission: 'catalog.categories.manage',
      message: `The category “${reference.name}” does not exist here. Creating a category needs the “Manage categories” permission — map it to an existing category instead.`,
      resolutionFor: { kind: 'MAP_CATEGORY', label: `Choose an existing category for “${reference.name}”`, targetKey: reference.key, choices: context.candidates },
    };
  }
  return { ...base, action: 'CREATE', targetId: null, requiresPermission: 'catalog.categories.manage', message: `The category “${reference.name}” will be created.` };
}

function resolveBrandReference(
  reference: TransferWorkbook['brands'][number],
  resolutions: ResolutionIndex,
  context: {
    brandById: Map<string, { id: string; name: string; slug: string }>;
    brandBySlug: Map<string, { id: string; name: string; slug: string }>;
    brandByName: Map<string, { id: string; name: string; slug: string }>;
    canManageBrands: boolean;
    candidates: Array<{ id: string; label: string }>;
  },
): ReferencePlan {
  const base = { sourceId: reference.id, name: reference.name, slug: reference.slug || slugifyProductTitle(reference.name) };
  if (reference.id && context.brandById.has(reference.id)) {
    const existing = context.brandById.get(reference.id)!;
    return { ...base, action: 'REUSE', targetId: existing.id, name: existing.name, slug: existing.slug };
  }
  const bySlug = reference.slug ? context.brandBySlug.get(reference.slug.toLowerCase()) : undefined;
  if (bySlug) return { ...base, action: 'REUSE', targetId: bySlug.id, name: bySlug.name, slug: bySlug.slug };
  const byName = reference.name ? context.brandByName.get(reference.name.toLowerCase()) : undefined;
  if (byName) return { ...base, action: 'REUSE', targetId: byName.id, name: byName.name, slug: byName.slug };
  if (!context.canManageBrands) {
    return {
      ...base,
      action: 'MISSING',
      targetId: null,
      requiresPermission: 'catalog.brands.manage',
      message: `The brand “${reference.name}” does not exist here. Creating a brand needs the “Manage brands” permission — map it to an existing brand instead.`,
      resolutionFor: { kind: 'MAP_BRAND', label: `Choose an existing brand for “${reference.name}”`, targetKey: reference.key, choices: context.candidates },
    };
  }
  return { ...base, action: 'CREATE', targetId: null, requiresPermission: 'catalog.brands.manage', message: `The brand “${reference.name}” will be created.` };
}

function resolveProductCategory(
  product: TransferProduct,
  resolutions: ResolutionIndex,
  context: {
    categoryById: Map<string, { id: string; name: string; slug: string }>;
    categoryBySlug: Map<string, { id: string; name: string; slug: string }>;
    categoryTargetByKey: Map<string, PlannedReference>;
    canManageCategories: boolean;
  },
): ReferencePlan {
  const mapped = resolutions.mappedCategory.get(product.key);
  if (mapped) {
    const category = context.categoryById.get(mapped);
    if (!category) {
      return { action: 'CONFLICT', targetId: null, sourceId: product.categoryId, name: product.categoryName ?? '', slug: '', message: 'The category you chose no longer exists.' };
    }
    return { action: 'MAP', targetId: category.id, sourceId: product.categoryId, name: category.name, slug: category.slug };
  }
  if (product.categoryKey) {
    const planned = context.categoryTargetByKey.get(product.categoryKey);
    if (planned) return { ...planned, sourceId: product.categoryId, name: planned.name || product.categoryName || '' };
  }
  if (product.categoryId) {
    const existing = context.categoryById.get(product.categoryId);
    if (existing) return { action: 'REUSE', targetId: existing.id, sourceId: product.categoryId, name: existing.name, slug: existing.slug };
  }
  if (product.categoryName) {
    const byName = [...context.categoryById.values()].find((category) => category.name.toLowerCase() === product.categoryName!.toLowerCase());
    if (byName) return { action: 'REUSE', targetId: byName.id, sourceId: product.categoryId, name: byName.name, slug: byName.slug };
    const bySlug = context.categoryBySlug.get(slugifyProductTitle(product.categoryName));
    if (bySlug) return { action: 'REUSE', targetId: bySlug.id, sourceId: product.categoryId, name: bySlug.name, slug: bySlug.slug };
  }
  return {
    action: 'MISSING',
    targetId: null,
    sourceId: product.categoryId,
    name: product.categoryName ?? '',
    slug: '',
    message: `The category “${product.categoryName ?? product.categoryId ?? 'not specified'}” could not be resolved.`,
    resolutionFor: { kind: 'MAP_CATEGORY', label: 'Choose an existing category', targetKey: product.key, choices: [] },
  };
}

function resolveProductBrand(
  product: TransferProduct,
  resolutions: ResolutionIndex,
  context: {
    brandById: Map<string, { id: string; name: string; slug: string }>;
    brandBySlug: Map<string, { id: string; name: string; slug: string }>;
    brandByName: Map<string, { id: string; name: string; slug: string }>;
    brandTargetByKey: Map<string, PlannedReference>;
    canManageBrands: boolean;
  },
): ReferencePlan {
  const mapped = resolutions.mappedBrand.get(product.key);
  if (mapped) {
    const brand = context.brandById.get(mapped);
    if (!brand) return { action: 'CONFLICT', targetId: null, sourceId: product.brandId, name: product.brandName ?? '', slug: '', message: 'The brand you chose no longer exists.' };
    return { action: 'MAP', targetId: brand.id, sourceId: product.brandId, name: brand.name, slug: brand.slug };
  }
  if (product.brandKey) {
    const planned = context.brandTargetByKey.get(product.brandKey);
    if (planned) return { ...planned, sourceId: product.brandId, name: planned.name || product.brandName || '' };
  }
  if (product.brandId) {
    const existing = context.brandById.get(product.brandId);
    if (existing) return { action: 'REUSE', targetId: existing.id, sourceId: product.brandId, name: existing.name, slug: existing.slug };
  }
  if (product.brandName) {
    const byName = context.brandByName.get(product.brandName.toLowerCase());
    if (byName) return { action: 'REUSE', targetId: byName.id, sourceId: product.brandId, name: byName.name, slug: byName.slug };
  }
  return {
    action: 'MISSING',
    targetId: null,
    sourceId: product.brandId,
    name: product.brandName ?? '',
    slug: '',
    message: `The brand “${product.brandName ?? product.brandId ?? 'not specified'}” could not be resolved.`,
    resolutionFor: { kind: 'MAP_BRAND', label: 'Choose an existing brand', targetKey: product.key, choices: [] },
  };
}

function belongsToVariant(row: { variantKey: string; variantId: string | null; productKey: string }, variant: TransferVariant): boolean {
  if (row.variantKey && variant.key) return row.variantKey === variant.key;
  if (row.variantId && variant.id) return row.variantId === variant.id;
  return false;
}

function belongsToProduct(row: { productKey: string; productId: string | null }, product: TransferProduct): boolean {
  if (row.productKey && product.key) return row.productKey === product.key;
  if (row.productId && product.id) return row.productId === product.id;
  return false;
}

function findAttributeValueByName(values: Array<{ id: string; attributeId: string; value: string }>, attributeId: string, name: string | null): string | null {
  if (!name) return null;
  const match = values.find((value) => value.attributeId === attributeId && value.value.toLowerCase() === name.toLowerCase());
  return match?.id ?? null;
}

function resolveOptionId(
  fieldId: string | null,
  optionId: string | null,
  optionValue: string | null,
  fields: Map<string, { id: string; options: Array<{ id: string; value: string }> }>,
): string | null {
  if (!fieldId) return null;
  const field = fields.get(fieldId);
  if (!field) return null;
  if (optionId && field.options.some((option) => option.id === optionId)) return optionId;
  if (optionValue) {
    const match = field.options.find((option) => option.value.toLowerCase() === optionValue.toLowerCase());
    return match?.id ?? null;
  }
  return null;
}

function suggestSku(baseSku: string, existing: Map<string, string>, inFile: Map<string, string>): string {
  for (let counter = 2; counter < 500; counter += 1) {
    const candidate = `${baseSku.slice(0, MAX_SKU_LENGTH - 4)}-${counter}`;
    if (!existing.has(candidate.toUpperCase()) && !inFile.has(candidate.toUpperCase())) return candidate;
  }
  return `${baseSku.slice(0, MAX_SKU_LENGTH - 6)}-NEW`;
}

type VariantPlanInput = {
  variant: TransferVariant;
  variantAttributes: TransferWorkbook['variantAttributes'];
  product: TransferProduct;
  productIdInTarget: string | null;
  baseSku: string;
  attributeIds: string[];
  attributeTargetByKey: Map<string, { action: PlannedReference['action']; targetId: string | null; message?: string }>;
  attributeValueTargetByKey: Map<string, { action: PlannedReference['action']; targetId: string | null; attributeId: string | null; message?: string }>;
  attributeValueById: Map<string, { id: string; attributeId: string; value: string }>;
  existingVariantsById: Map<string, { id: string; productId: string; sku: string }>;
  existingSkus: Map<string, string>;
  existingBarcodes: Map<string, string>;
  seenWorkbookBarcodes: Map<string, string>;
  usedVariantSkus: Set<string>;
  resolutions: ResolutionIndex;
  canEditCosts: boolean;
};

function planVariant(input: VariantPlanInput): { plan: PlannedVariant; issues: Array<Omit<ImportIssue, 'productKey'>> } {
  const { variant, product } = input;
  const issues: Array<Omit<ImportIssue, 'productKey'>> = [];
  const sku = variant.sku.trim().toUpperCase();
  let action: PlannedVariant['action'] = 'CREATE';
  let reason: string | null = null;

  const block = (message: string, code: string, resolution?: ImportIssue['resolution']) => {
    action = 'BLOCKED';
    reason = message;
    issues.push({ severity: 'error', code, message, resolution });
  };

  /*
   * A variant id that already exists must never be attached to the wrong
   * product. If it belongs to the product being imported it means this exact
   * variant is already here — which is a conflict for a create-only import,
   * never an update. If it belongs to a different product it is reported as a
   * cross-product conflict and the import of this product stops.
   */
  if (variant.id) {
    const existing = input.existingVariantsById.get(variant.id);
    if (existing) {
      if (input.productIdInTarget && existing.productId === input.productIdInTarget) {
        block(`The variant “${existing.sku}” already exists on this product. Import is create-only and will not change it.`, 'VARIANT_EXISTS');
      } else {
        block(`The variant id in this workbook already belongs to a different product in this database (“${existing.sku}”). It will never be attached to “${product.title}”.`, 'VARIANT_ID_CONFLICT');
      }
    }
  }

  if (sku.length < 2) block('A variant is missing its SKU.', 'VARIANT_SKU_INVALID');
  if (sku.length > MAX_SKU_LENGTH) block(`The variant SKU “${sku}” is longer than ${MAX_SKU_LENGTH} characters.`, 'VARIANT_SKU_TOO_LONG');
  if (sku) {
    if (input.existingSkus.has(sku)) {
      block(`The variant SKU “${sku}” is already used by ${input.existingSkus.get(sku)}.`, 'VARIANT_SKU_CONFLICT');
    } else if (sku === input.baseSku) {
      block(`The variant SKU “${sku}” is the same as the product base SKU.`, 'VARIANT_SKU_SAME_AS_BASE');
    } else if (input.usedVariantSkus.has(sku)) {
      block(`The variant SKU “${sku}” appears twice in this workbook.`, 'VARIANT_SKU_DUPLICATE');
    } else {
      input.usedVariantSkus.add(sku);
    }
  }

  /*
   * Attribute assignments for this variant, from the Variant Attributes sheet.
   * Every value must resolve to an existing AttributeValue that belongs to one
   * of this product's attributes — the create command enforces the same rule,
   * but reporting it here means the preview can say so before anything runs.
   */
  const attributeValueIds: Record<string, string> = {};
  const assignments = input.variantAttributes.filter((row) => belongsToVariant(row, variant));
  for (const row of assignments) {
    const attributeTarget = row.attributeKey ? input.attributeTargetByKey.get(row.attributeKey) : undefined;
    const attributeId =
      attributeTarget?.targetId ??
      (row.attributeId && input.attributeIds.includes(row.attributeId) ? row.attributeId : null);
    if (!attributeId) {
      block(`The variant “${sku}” uses the attribute “${row.attributeName ?? row.attributeId ?? 'unknown'}”, which could not be resolved.`, 'VARIANT_ATTRIBUTE_UNRESOLVED');
      continue;
    }
    if (!input.attributeIds.includes(attributeId)) {
      block(`The variant “${sku}” uses an attribute that is not one of this product's attributes.`, 'VARIANT_ATTRIBUTE_NOT_ON_PRODUCT');
      continue;
    }
    const valueTarget = row.attributeValueKey ? input.attributeValueTargetByKey.get(row.attributeValueKey) : undefined;
    const valueId =
      valueTarget?.targetId ??
      (row.attributeValueId && input.attributeValueById.has(row.attributeValueId) ? row.attributeValueId : null);
    if (!valueId) {
      block(`The variant “${sku}” uses the attribute value “${row.attributeValue ?? row.attributeValueId ?? 'unknown'}”, which could not be resolved.`, 'VARIANT_ATTRIBUTE_VALUE_UNRESOLVED');
      continue;
    }
    const value = input.attributeValueById.get(valueId);
    if (value && value.attributeId !== attributeId) {
      block(`The attribute value “${row.attributeValue}” does not belong to the attribute “${row.attributeName ?? attributeId}”.`, 'VARIANT_ATTRIBUTE_VALUE_MISMATCH');
      continue;
    }
    attributeValueIds[attributeId] = valueId;
  }
  if (input.attributeIds.length > 0 && assignments.length !== input.attributeIds.length) {
    block(
      `The variant “${sku}” must give a value for each of the product's ${input.attributeIds.length} attribute(s); it has ${assignments.length}.`,
      'VARIANT_ATTRIBUTES_INCOMPLETE',
    );
  }

  const barcodePlan: PlannedVariant['barcode'] = (() => {
    const regenerate = input.resolutions.regenerateBarcode.has(`${product.key}:${variant.key}`);
    const supplied = variant.barcode?.trim() ?? '';
    if (!supplied) return { value: null, action: 'GENERATE' as const };
    if (regenerate) return { value: null, action: 'REGENERATE' as const, reason: 'You chose to generate a new barcode.' };
    if (!isValidEan13(supplied)) {
      block(`The variant barcode “${supplied}” is not a valid EAN-13.`, 'VARIANT_BARCODE_INVALID', {
        kind: 'REGENERATE_BARCODE',
        label: 'Generate a new barcode instead',
        targetKey: `${product.key}:${variant.key}`,
      });
      return { value: null, action: 'REGENERATE' as const, reason: 'The supplied barcode is not a valid EAN-13.' };
    }
    if (input.existingBarcodes.has(supplied) || input.seenWorkbookBarcodes.has(supplied)) {
      block(`The variant barcode “${supplied}” is already used by another item.`, 'VARIANT_BARCODE_CONFLICT', {
        kind: 'REGENERATE_BARCODE',
        label: 'Generate a new barcode instead',
        targetKey: `${product.key}:${variant.key}`,
      });
      return { value: null, action: 'REGENERATE' as const, reason: 'The supplied barcode is already in use.' };
    }
    input.seenWorkbookBarcodes.set(supplied, product.key);
    return { value: supplied, action: 'SUPPLIED' as const };
  })();

  if (variant.currentCost !== null && variant.currentCost !== '' && !input.canEditCosts) {
    issues.push({ severity: 'warning', code: 'COST_IGNORED', message: `The cost on variant “${sku}” will not be imported because you do not have the “Edit current cost” permission.` });
  }

  return {
    plan: {
      key: variant.key,
      sourceId: variant.id,
      sku,
      label: variant.label || DEFAULT_VARIANT_LABEL,
      action,
      reason,
      barcode: barcodePlan,
      attributeValueIds,
      cost: variant.currentCost && input.canEditCosts ? variant.currentCost : null,
    },
    issues,
  };
}

async function loadExistingSkus(workbook: TransferWorkbook): Promise<Map<string, string>> {
  const skus = new Set<string>();
  for (const product of workbook.products) if (product.baseSku) skus.add(product.baseSku.trim().toUpperCase());
  for (const variant of workbook.variants) if (variant.sku) skus.add(variant.sku.trim().toUpperCase());
  if (skus.size === 0) return new Map();
  const list = [...skus];
  const [products, variants, stockItems] = await Promise.all([
    prisma.product.findMany({ where: { baseSku: { in: list, mode: 'insensitive' } }, select: { baseSku: true, title: true } }),
    prisma.productVariant.findMany({ where: { sku: { in: list, mode: 'insensitive' } }, select: { sku: true, product: { select: { title: true } } } }),
    prisma.stockItem.findMany({ where: { sku: { in: list, mode: 'insensitive' } }, select: { sku: true, title: true } }),
  ]);
  const map = new Map<string, string>();
  for (const product of products) map.set(product.baseSku.toUpperCase(), `the product “${product.title}”`);
  for (const variant of variants) map.set(variant.sku.toUpperCase(), `a variant of “${variant.product.title}”`);
  for (const item of stockItems) if (!map.has(item.sku.toUpperCase())) map.set(item.sku.toUpperCase(), `the stock item “${item.title}”`);
  return map;
}

async function loadExistingBarcodes(workbook: TransferWorkbook): Promise<Map<string, string>> {
  const barcodes = new Set<string>();
  for (const product of workbook.products) if (product.barcode) barcodes.add(product.barcode.trim());
  for (const variant of workbook.variants) if (variant.barcode) barcodes.add(variant.barcode.trim());
  if (barcodes.size === 0) return new Map();
  const list = [...barcodes];
  const [stockItems, variants] = await Promise.all([
    prisma.stockItem.findMany({ where: { barcode: { in: list } }, select: { barcode: true, title: true } }),
    prisma.productVariant.findMany({ where: { barcode: { in: list } }, select: { barcode: true, sku: true } }),
  ]);
  const map = new Map<string, string>();
  for (const item of stockItems) if (item.barcode) map.set(item.barcode, `“${item.title}”`);
  for (const variant of variants) if (variant.barcode && !map.has(variant.barcode)) map.set(variant.barcode, `the variant “${variant.sku}”`);
  return map;
}
