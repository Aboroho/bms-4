'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ProductForm, type ProductFormInitial } from '@/features/catalogue/ui/components/product-form';
import type { AttributeOption, VariantRow } from '@/features/catalogue/ui/components/variant-matrix';
import { getProductDraft } from '@/features/catalogue/ui/drafts/product-draft-store';
import { duplicateVariantSku, type ProductDraft } from '@/features/catalogue/domain/product-draft';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';

/**
 * Loads a browser-stored duplication draft and prefills the normal product
 * create form with it.
 *
 * The draft is read from IndexedDB on the client — it never existed on the
 * server. The form that is opened is exactly the same `ProductForm` used for a
 * product created by hand, and submitting it goes through the same
 * `createProductAction`, so there is no second creation pathway and no rule is
 * bypassed. If the draft cannot be found (another browser, cleared storage, or
 * another user's id) the user is told plainly and offered an empty form.
 */
export function ProductDraftLoader({
  draftId,
  userId,
  initial,
  categories,
  brands,
  attributes,
}: {
  draftId: string;
  userId: string;
  initial: ProductFormInitial;
  categories: Array<{ id: string; name: string; parentId: string | null }>;
  brands: Array<{ id: string; name: string }>;
  attributes: AttributeOption[];
}) {
  const router = useRouter();
  const [state, setState] = React.useState<{ status: 'loading' | 'ready' | 'missing'; draft: ProductDraft | null }>({ status: 'loading', draft: null });

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const draft = await getProductDraft(userId, draftId);
        if (cancelled) return;
        setState(draft ? { status: 'ready', draft } : { status: 'missing', draft: null });
      } catch {
        if (!cancelled) setState({ status: 'missing', draft: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draftId, userId]);

  if (state.status === 'loading') {
    return <p className="text-sm text-muted-foreground">Loading your draft…</p>;
  }
  if (state.status === 'missing' || !state.draft) {
    return (
      <div className="space-y-3 rounded-lg border p-4">
        <p className="text-sm font-medium">This draft is not available in this browser.</p>
        <p className="text-sm text-muted-foreground">
          Duplication drafts are stored in the browser that created them, and only for the account that created them. Open the Products list to
          start a new duplicate, or create the product from scratch.
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => router.push('/products')}>
            Back to products
          </Button>
          <Button onClick={() => router.push('/products/new')}>Start an empty product</Button>
        </div>
      </div>
    );
  }

  const draft = state.draft;
  return (
    <ProductForm
      initial={applyDraftToInitial(initial, draft)}
      categories={categories}
      brands={brands}
      attributes={attributes}
    />
  );
}

/**
 * Merges a draft into the create form's initial values.
 *
 * Every relationship identity in the draft is a *client-side* key: variant rows
 * carry `key: draft-variant-…` and no `id`, so the form cannot mistake them for
 * existing database records, and no `barcode` is present — the server generates
 * fresh ones when the product is created.
 */
export function applyDraftToInitial(initial: ProductFormInitial, draft: ProductDraft): ProductFormInitial {
  const values = draft.values;
  const variants: VariantRow[] = draft.variants.map((variant) => {
    const label = variant.label || DEFAULT_VARIANT_LABEL;
    return {
      // A client-side identity only; `id` stays undefined on purpose.
      key: variant.key,
      sku: variant.sku || duplicateVariantSku(values.baseSku, label),
      // Never a barcode: the creation pipeline generates one.
      barcode: null,
      label,
      attributeValueIds: variant.attributeValueIds,
      sellingPrice: variant.sellingPrice,
      discountPrice: variant.discountPrice,
      discountDisabled: variant.discountDisabled,
      lowStockThreshold: variant.lowStockThreshold,
      cost: variant.cost,
      imageUrl: variant.imageUrl || undefined,
      isActive: variant.isActive,
      protected: false,
    };
  });

  return {
    ...initial,
    draft,
    userId: draft.userId,
    title: values.title,
    slug: values.slug,
    baseSku: values.baseSku,
    productType: values.productType,
    categoryId: values.categoryId,
    brandId: values.brandId || '',
    shortDescription: values.shortDescription,
    description: values.description,
    descriptionContent: values.descriptionContent ?? null,
    shortDescriptionContent: values.shortDescriptionContent ?? null,
    sellingPrice: values.sellingPrice,
    discountPrice: values.discountPrice,
    lowStockThreshold: values.lowStockThreshold,
    isFeatured: values.isFeatured,
    seoTitle: values.seoTitle,
    seoDescription: values.seoDescription,
    socialTitle: values.socialTitle,
    socialDescription: values.socialDescription,
    socialImage: values.socialImage,
    baseCost: values.baseCost,
    weightGrams: values.weightGrams,
    productLengthMm: values.productLengthMm,
    productWidthMm: values.productWidthMm,
    productHeightMm: values.productHeightMm,
    capacityMl: values.capacityMl,
    strapDropMm: values.strapDropMm,
    countryOfOrigin: values.countryOfOrigin,
    warrantyMonths: values.warrantyMonths,
    warrantyDetails: values.warrantyDetails,
    // Duplicates always start inactive — the existing safety behaviour.
    status: 'INACTIVE',
    primaryImage: draft.primaryImage,
    images: draft.images.map((image) => ({ url: image.url, alt: image.alt ?? undefined })),
    specifications: draft.specifications.map((specification) => ({ label: specification.label, value: specification.value })),
    tags: draft.tags,
    attributeIds: draft.attributeIds,
    attributePriorities: draft.attributePriorities,
    attributeImages: draft.attributeImages,
    attributeValueSelection: draft.attributeValueSelection ?? {},
    categoryAttributeValues: draft.categoryAttributeValues,
    sizeGuideOverride: draft.sizeGuideOverride as ProductFormInitial['sizeGuideOverride'],
    variants,
  };
}
