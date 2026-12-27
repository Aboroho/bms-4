'use server';

import { revalidatePath } from 'next/cache';

import { activateProduct, archiveProduct, deactivateProduct, restoreProduct } from '@/features/catalogue/application/commands/product-lifecycle';
import { deleteProductPermanently, getProductDeletionCheck } from '@/features/catalogue/application/commands/delete-product';
import { createProduct } from '@/features/catalogue/application/commands/create-product';
import { getProductDuplicationSource } from '@/features/catalogue/application/queries/product-duplication-source';
import { getProductCartOptions, getProductQuickView } from '@/features/catalogue/application/queries/product-grid';
import { buildProductExport } from '@/features/catalogue/application/transfer/export-products';
import { previewProductImport, commitProductImport } from '@/features/catalogue/application/transfer/import-workflow';
import { serializeWorkbook } from '@/features/catalogue/domain/transfer/workbook-serializer';
import { writeXlsx } from '@/lib/xlsx';
import { setStockItemCost } from '@/features/catalogue/application/commands/set-stock-item-cost';
import { setAttributeImagePriority } from '@/features/catalogue/application/commands/set-attribute-image-priority';
import { updateProduct } from '@/features/catalogue/application/commands/update-product';
import { updateProductClassification } from '@/features/catalogue/application/commands/update-product-classification';
import { updateProductContent } from '@/features/catalogue/application/commands/update-product-content';
import { updateProductMedia } from '@/features/catalogue/application/commands/update-product-media';
import { updateProductPricing } from '@/features/catalogue/application/commands/update-product-pricing';
import { updateProductStockPolicy } from '@/features/catalogue/application/commands/update-product-stock-policy';
import { updateVariantBulk } from '@/features/catalogue/application/commands/update-variant-bulk';
import { updateVariantMedia } from '@/features/catalogue/application/commands/update-variant-media';
import { updateVariantPricing } from '@/features/catalogue/application/commands/update-variant-pricing';
import {
  deleteCategoryAttributeDefinition,
  listCategoryAttributeDefinitions,
  setCategoryAttributeActive,
  upsertCategoryAttributeDefinition,
} from '@/features/catalogue/application/commands/category-attributes';
import { deleteCategorySizeGuide, upsertCategorySizeGuide } from '@/features/catalogue/application/commands/size-guides';
import { getCategorySizeGuide, listCategoryAttributeFields } from '@/features/catalogue/application/queries/product-extras';
import { globalAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import {
  archiveProductSchema,
  bulkVariantUpdateSchema,
  createProductSchema,
  setAttributeImagePrioritySchema,
  setProductCostSchema,
  setStockItemCostSchema,
  updateProductClassificationSchema,
  updateProductContentSchema,
  updateProductMediaSchema,
  updateProductPricingSchema,
  updateProductSchema,
  updateProductStockPolicySchema,
  updateVariantMediaSchema,
  updateVariantPricingSchema,
  upsertCategoryAttributeDefinitionSchema,
  setCategoryAttributeActiveSchema,
  deleteCategoryAttributeDefinitionSchema,
  upsertCategorySizeGuideSchema,
  deleteCategorySizeGuideSchema,
  productDuplicationSourceSchema,
  setProductActiveSchema,
  deleteProductSchema,
  productDeletionCheckSchema,
} from '@/features/catalogue/schemas/catalogue.schema';
import { productExportFilterSchema, importWorkbookPayloadSchema, importCommitPayloadSchema } from '@/features/catalogue/schemas/transfer.schema';
import { z } from 'zod';

const categoryFieldsLookupSchema = z.object({ categoryId: z.string().min(1) });

/**
 * Server actions for the catalogue.
 *
 * Two shapes live here on purpose:
 *   • the whole-form actions (`create`/`update`), version-checked; and
 *   • the focused quick actions, each validated by its own schema so a price or a
 *     threshold can change without posting (and re-validating) the entire form.
 *
 * Every action revalidates the list, the detail page and inventory, because a
 * product change is visible in all three.
 */
function revalidateProduct(productId: string) {
  revalidatePath('/products');
  revalidatePath(`/products/${productId}`);
  revalidatePath('/inventory');
}

export const createProductAction = globalAction({ permissions: ['products.create'], schema: createProductSchema, module: 'products', action: 'CREATE', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await createProduct(user, input);
    revalidatePath('/products');
    revalidatePath('/inventory');
    return result;
  },
);

export const updateProductAction = globalAction({ permissions: ['products.content.edit'], schema: updateProductSchema, module: 'products', action: 'UPDATE', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProduct(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const archiveProductAction = globalAction({ permissions: ['products.archive'], schema: archiveProductSchema, module: 'products', action: 'ARCHIVE', entityType: 'Product' },
  async ({ input, user }) => {
    await archiveProduct(user, input.productId, input.reason);
    revalidateProduct(input.productId);
    return { id: input.productId };
  },
);

export const restoreProductAction = globalAction({ permissions: ['products.restore'], schema: archiveProductSchema.pick({ productId: true }), module: 'products', action: 'RESTORE', entityType: 'Product' },
  async ({ input, user }) => {
    await restoreProduct(user, input.productId);
    revalidateProduct(input.productId);
    return { id: input.productId };
  },
);

/**
 * Returns everything the browser needs to build a **duplication draft**.
 *
 * This action creates nothing. Duplication is now browser-only: the client
 * stores the draft in IndexedDB, opens the normal product create form prefilled
 * with it, and the product is only written to the database when that form is
 * submitted through `createProductAction` — the existing creation pipeline.
 * The old database-level `duplicateProduct` command has been removed; see
 * application/queries/product-duplication-source.ts.
 */
export const getProductDuplicationSourceAction = globalAction(
  { permissions: ['products.create'], schema: productDuplicationSourceSchema, module: 'products', action: 'DUPLICATE_DRAFT_READ', entityType: 'Product' },
  async ({ input, user }) => {
    return getProductDuplicationSource(user, input.productId);
  },
);

/**
 * Builds a product export workbook.
 *
 * The bytes are produced on the server from the caller's own permissions:
 * `products.export` is required, and cost columns exist in the file only when
 * the caller also holds `costs.view`. The client receives base64 and never sees
 * a cost it was not entitled to.
 */
export const exportProductsAction = globalAction(
  { permissions: ['products.export'], schema: productExportFilterSchema, module: 'products', action: 'PRODUCTS_EXPORTED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await buildProductExport(user, input);
    const serialized = serializeWorkbook(result.workbook, { includeCosts: result.includeCosts });
    const bytes = writeXlsx({ sheets: serialized.sheets, images: result.images });
    return {
      fileName: `products-${new Date().toISOString().slice(0, 10)}.xlsx`,
      contentBase64: Buffer.from(bytes).toString('base64'),
      productCount: result.productCount,
      includeCosts: result.includeCosts,
      imageWarnings: result.imageWarnings,
      missingProductIds: result.missingProductIds,
    };
  },
);

/** Parses and validates an uploaded workbook and returns the import preview. */
export const previewProductImportAction = globalAction(
  { permissions: ['products.import'], schema: importWorkbookPayloadSchema, module: 'products', action: 'PRODUCT_IMPORT_PREVIEWED', entityType: 'Product' },
  async ({ input, user }) => {
    return previewProductImport(user, input.contentBase64, input.options);
  },
);

/** Imports the previewed workbook. Create-only; never updates an existing product. */
export const commitProductImportAction = globalAction(
  { permissions: ['products.import'], schema: importCommitPayloadSchema, module: 'products', action: 'PRODUCTS_IMPORTED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await commitProductImport(user, input.contentBase64, input.options, input.previewToken);
    if (result.summary.imported > 0) {
      revalidatePath('/products');
      revalidatePath('/inventory');
    }
    return result;
  },
);

/** Deactivate (ACTIVE -> INACTIVE) — same permission family as archiving. */
export const deactivateProductAction = globalAction({ permissions: ['products.archive'], schema: setProductActiveSchema, module: 'products', action: 'DEACTIVATE', entityType: 'Product' },
  async ({ input, user }) => {
    await deactivateProduct(user, input.productId, input.reason);
    revalidateProduct(input.productId);
    return { id: input.productId };
  },
);

/** Activate (INACTIVE -> ACTIVE) — same permission family as restoring. */
export const activateProductAction = globalAction({ permissions: ['products.restore'], schema: setProductActiveSchema.pick({ productId: true }), module: 'products', action: 'ACTIVATE', entityType: 'Product' },
  async ({ input, user }) => {
    await activateProduct(user, input.productId);
    revalidateProduct(input.productId);
    return { id: input.productId };
  },
);

/**
 * Permanently delete a product (`products.delete`, elevated global permission).
 *
 * The permission is enforced three times over: here by the action guard, again
 * inside `deleteProductPermanently`, and once more by the database foreign keys
 * for the history tables. Every protected association is re-counted inside the
 * deleting transaction after the product row is locked, so a product that
 * gained an order, a movement, a review or a site publication a moment ago is
 * refused rather than deleted. Archive remains the reversible alternative and
 * is unaffected by this action.
 */
export const deleteProductAction = globalAction({ permissions: ['products.delete'], schema: deleteProductSchema, module: 'products', action: 'DELETE', entityType: 'Product' },
  async ({ input, user }) => {
    // The typed confirmation is verified server-side against the real SKU.
    const product = await prisma.product.findUnique({ where: { id: input.productId }, select: { baseSku: true } });
    if (!product) return { id: input.productId };
    if (product.baseSku.trim().toLowerCase() !== input.confirmation.trim().toLowerCase()) {
      throw new ValidationError(`Type the product SKU (${product.baseSku}) exactly to confirm this permanent deletion.`);
    }
    const deleted = await deleteProductPermanently(user, input.productId, input.reason);
    revalidatePath('/products');
    revalidatePath('/inventory');
    revalidatePath('/stock');
    return { id: input.productId, title: deleted.title, baseSku: deleted.baseSku };
  },
);

/**
 * The active, sellable variants of one product, for the Add to Cart dialog on
 * the Product List and on Product Detail.
 *
 * Read-only and inventory-neutral: it returns stock item ids with display
 * snapshots and writes nothing, reserves nothing and mutates no balance. The
 * staff cart itself stays in the browser (`CartProvider` / `useCart`); the
 * order form re-validates every figure on the server when the cart is imported
 * into an order. Inactive products, archived products and inactive variants are
 * refused here, on the server, whatever the browser renders.
 */
export const getProductCartOptionsAction = globalAction({ permissions: ['products.view'], schema: productDeletionCheckSchema, module: 'products', action: 'CART_OPTIONS', entityType: 'Product' },
  async ({ input }) => getProductCartOptions(input.productId),
);

/**
 * Product List quick view for ONE product, loaded lazily when the dialog
 * opens. `products.view` gates the product/variant information; the Stock
 * scope figures are merged server-side only for a viewer holding
 * `inventory.stock.view` in an assigned store (super admins included) and
 * stay absent — never zeroed — for everyone else. Store scopes are resolved
 * from the session inside the read model, so a forged direct call cannot
 * widen them.
 */
export const getProductQuickViewAction = globalAction({ permissions: ['products.view'], schema: productDeletionCheckSchema, module: 'products', action: 'QUICK_VIEW', entityType: 'Product' },
  async ({ input, user }) => getProductQuickView(user, input.productId),
);

/**
 * Read-only deletion eligibility for the Product List and Product Detail: is
 * this product deletable, and if not, what exactly is protecting it. Requires
 * `products.view` only — it reveals nothing the viewer cannot already see —
 * and reports `permitted: false` for anyone without `products.delete`, which
 * is what hides the Delete action.
 */
export const getProductDeletionCheckAction = globalAction({ permissions: ['products.view'], schema: productDeletionCheckSchema, module: 'products', action: 'DELETION_CHECK', entityType: 'Product' },
  async ({ input, user }) => getProductDeletionCheck(user, input.productId),
);

/**
 * The current unit cost of one sellable item (regular product or one variant).
 * `costs.edit` is required — and enforced here as well as in the command, not
 * only by hiding the field.
 */
export const setStockItemCostAction = globalAction({ permissions: ['costs.edit'], schema: setStockItemCostSchema, module: 'products', action: 'SET_COST', entityType: 'StockItem' },
  async ({ input, user }) => {
    const result = await setStockItemCost(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

/** Legacy entry point that addressed the cost through a variant id. */
export const setProductCostAction = globalAction({ permissions: ['costs.edit'], schema: setProductCostSchema, module: 'products', action: 'SET_COST', entityType: 'StockItem' },
  async ({ input, user }) => {
    const result = await setStockItemCost(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateProductPricingAction = globalAction({ permissions: ['products.pricing.edit'], schema: updateProductPricingSchema, module: 'products', action: 'PRICING_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProductPricing(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateVariantPricingAction = globalAction({ permissions: ['products.pricing.edit'], schema: updateVariantPricingSchema, module: 'products', action: 'VARIANT_PRICING_UPDATED', entityType: 'ProductVariant' },
  async ({ input, user }) => {
    const result = await updateVariantPricing(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateVariantBulkAction = globalAction({ permissions: ['products.content.edit'], schema: bulkVariantUpdateSchema, module: 'products', action: 'VARIANT_BULK_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateVariantBulk(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateProductClassificationAction = globalAction({ permissions: ['products.content.edit'], schema: updateProductClassificationSchema, module: 'products', action: 'CLASSIFICATION_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProductClassification(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateProductStockPolicyAction = globalAction({ permissions: ['products.stock_policy.manage'], schema: updateProductStockPolicySchema, module: 'products', action: 'STOCK_POLICY_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProductStockPolicy(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateProductContentAction = globalAction({ permissions: ['products.content.edit'], schema: updateProductContentSchema, module: 'products', action: 'CONTENT_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProductContent(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateProductMediaAction = globalAction({ permissions: ['products.media.manage'], schema: updateProductMediaSchema, module: 'products', action: 'MEDIA_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await updateProductMedia(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const updateVariantMediaAction = globalAction({ permissions: ['products.media.manage'], schema: updateVariantMediaSchema, module: 'products', action: 'VARIANT_MEDIA_UPDATED', entityType: 'ProductVariant' },
  async ({ input, user }) => {
    const result = await updateVariantMedia(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

export const setAttributeImagePriorityAction = globalAction({ permissions: ['products.media.manage'], schema: setAttributeImagePrioritySchema, module: 'products', action: 'ATTRIBUTE_IMAGE_PRIORITY_UPDATED', entityType: 'Product' },
  async ({ input, user }) => {
    const result = await setAttributeImagePriority(user, input);
    revalidateProduct(input.productId);
    return result;
  },
);

/* -------------------------------------------------------------------------- */
/* Category-scoped product attributes and size guides                         */
/*                                                                            */
/* Reusable "additional information" definitions. Managing them reuses the   */
/* existing catalog.attributes.manage / catalog.categories.manage             */
/* permissions; the product form only READS them (products.view).             */
/* -------------------------------------------------------------------------- */

export const upsertCategoryAttributeAction = globalAction(
  { permissions: ['catalog.attributes.manage'], schema: upsertCategoryAttributeDefinitionSchema, module: 'products', action: 'CATEGORY_ATTRIBUTE_SAVED', entityType: 'CategoryAttribute' },
  async ({ input, user }) => {
    const result = await upsertCategoryAttributeDefinition(user, input);
    revalidatePath('/products/new');
    revalidatePath('/products');
    return result;
  },
);

export const setCategoryAttributeActiveAction = globalAction(
  { permissions: ['catalog.attributes.manage'], schema: setCategoryAttributeActiveSchema, module: 'products', action: 'CATEGORY_ATTRIBUTE_STATUS_CHANGED', entityType: 'CategoryAttribute' },
  async ({ input, user }) => {
    const result = await setCategoryAttributeActive(user, input);
    revalidatePath('/products/new');
    return result;
  },
);

export const deleteCategoryAttributeAction = globalAction(
  { permissions: ['catalog.attributes.manage'], schema: deleteCategoryAttributeDefinitionSchema, module: 'products', action: 'CATEGORY_ATTRIBUTE_DELETED', entityType: 'CategoryAttribute' },
  async ({ input, user }) => {
    const result = await deleteCategoryAttributeDefinition(user, input);
    revalidatePath('/products/new');
    return result;
  },
);

export const upsertCategorySizeGuideAction = globalAction(
  { permissions: ['catalog.categories.manage'], schema: upsertCategorySizeGuideSchema, module: 'products', action: 'CATEGORY_SIZE_GUIDE_SAVED', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await upsertCategorySizeGuide(user, input);
    revalidatePath('/products/new');
    return result;
  },
);

export const deleteCategorySizeGuideAction = globalAction(
  { permissions: ['catalog.categories.manage'], schema: deleteCategorySizeGuideSchema, module: 'products', action: 'CATEGORY_SIZE_GUIDE_DELETED', entityType: 'Category' },
  async ({ input, user }) => {
    const result = await deleteCategorySizeGuide(user, input);
    revalidatePath('/products/new');
    return result;
  },
);

/**
 * Editor support for the product form: the selected category's attribute
 * definitions and size guide, plus the definition list for the manage dialog.
 * Read-only — writing goes through the manage actions above.
 */
export const getCategoryAttributeFieldsAction = globalAction(
  { permissions: ['products.view'], schema: categoryFieldsLookupSchema, module: 'products', action: 'CATEGORY_FIELDS_READ', entityType: 'Category' },
  async ({ input, user }) => {
    const fields = await listCategoryAttributeFields(user, input.categoryId);
    const sizeGuide = await getCategorySizeGuide(user, input.categoryId);
    return { fields, sizeGuide };
  },
);

export const listCategoryAttributeDefinitionsAction = globalAction(
  { permissions: ['catalog.attributes.manage'], schema: categoryFieldsLookupSchema, module: 'products', action: 'CATEGORY_ATTRIBUTE_LIST_READ', entityType: 'Category' },
  async ({ input, user }) => {
    const definitions = await listCategoryAttributeDefinitions(user, input.categoryId);
    const sizeGuide = await getCategorySizeGuide(user, input.categoryId);
    return { definitions, sizeGuide };
  },
);
