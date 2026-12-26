'use client';

import * as React from 'react';
import { ProductGallery, type GalleryImage } from './product-gallery';
import { ProductPurchasePanel, type PickerAxis, type PickerProduct, type PickerVariant } from './product-purchase-panel';

/**
 * The product Overview, laid out as an ecommerce single-product page rather
 * than an internal admin dashboard.
 *
 * Desktop (`lg` and up): two columns — gallery on the left, product
 * information, attribute selection and cart controls on the right. Mobile: the
 * gallery comes first, then the title and price, then attribute selection and
 * the compact quantity/cart controls, and then the detail sections. Everything
 * is `min-w-0` and every wide element (thumbnail strip, size chart) scrolls
 * inside itself, so a phone never gets a horizontal scrollbar or clipped text.
 *
 * This component is the client boundary that owns the selected variant, so the
 * gallery can follow the variant's inherited image while the rest of the
 * Overview stays server-rendered and arrives as `children`.
 */
export function ProductOverviewLayout({
  product,
  axes,
  variants,
  galleryImages,
  focusedStockItemId,
  badges,
  editActions,
  summary,
  children,
}: {
  product: PickerProduct;
  axes: PickerAxis[];
  variants: PickerVariant[];
  galleryImages: GalleryImage[];
  focusedStockItemId?: string | null;
  /** Status/type badges rendered next to the title (server-rendered). */
  badges?: React.ReactNode;
  /** Editing entry points, shown only when the viewer may edit. */
  editActions?: React.ReactNode;
  /** Short description, rendered under the title by the server. */
  summary?: React.ReactNode;
  /** The remaining ecommerce sections (description, specifications, size guide, …). */
  children?: React.ReactNode;
}) {
  const [selectedVariant, setSelectedVariant] = React.useState<PickerVariant | null>(null);
  const handleVariantChange = React.useCallback((variant: PickerVariant | null) => setSelectedVariant(variant), []);
  /*
   * The image the current selection should show. The panel resolves it with the
   * shared selection-image rules and reports it here, so the gallery and the
   * inline thumbnail can never disagree — and so a partially selected attribute
   * value with an image of its own is shown immediately, the same way the
   * order-creation picker and the Add to Cart dialog already do it.
   */
  const [selectionImageUrl, setSelectionImageUrl] = React.useState<string | null>(product.imageUrl ?? null);
  const handleSelectionImageChange = React.useCallback((imageUrl: string | null) => setSelectionImageUrl(imageUrl), []);

  return (
    <div className="min-w-0 space-y-6">
      <div className="grid min-w-0 gap-5 lg:grid-cols-2 lg:gap-8">
        {/* Gallery: first on mobile, left column on desktop. */}
        <div className="min-w-0 lg:sticky lg:top-4 lg:self-start">
          <ProductGallery
            images={galleryImages}
            title={product.title}
            activeImageUrl={selectionImageUrl ?? selectedVariant?.imageUrl ?? null}
          />
        </div>

        {/* Information, attribute selection and cart controls. */}
        <div className="min-w-0 space-y-4">
          <div className="min-w-0 space-y-2">
            {/* Not a heading: the page header already carries the product title
                as its h1, so a second heading here duplicates the accessible
                name and breaks heading navigation. The visible title stays a
                styled paragraph. */}
            <p className="break-words text-xl font-semibold leading-tight sm:text-2xl" aria-hidden="true">{product.title}</p>
            <div className="flex flex-wrap items-center gap-1.5">{badges}</div>
            {summary ? <div className="min-w-0 text-muted-foreground">{summary}</div> : null}
          </div>

          <ProductPurchasePanel
            product={product}
            axes={axes}
            variants={variants}
            focusedStockItemId={focusedStockItemId}
            onVariantChange={handleVariantChange}
            onSelectionImageChange={handleSelectionImageChange}
          />

          {editActions ? <div className="flex flex-wrap gap-2 border-t pt-3">{editActions}</div> : null}
        </div>
      </div>

      {children ? <div className="min-w-0 space-y-4">{children}</div> : null}
    </div>
  );
}
