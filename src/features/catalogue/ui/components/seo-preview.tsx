'use client';

import * as React from 'react';
import { Globe } from 'lucide-react';

/**
 * Live search-result and social-sharing preview for the product form's SEO
 * section.
 *
 * The fallback rules mirror the public catalogue (see the Product schema:
 * social fields fall back to their SEO/plain counterparts, and the SEO fields
 * fall back to the product's own title and short description — exactly how the
 * storefront feed and public API behave when a field is empty):
 *
 *   search title       seoTitle       || title
 *   search description seoDescription || shortDescription (plain text)
 *   url                /products/{slug}
 *   social title       socialTitle    || seoTitle       || title
 *   social description socialDescription || seoDescription || shortDescription
 *   social image       socialImage    || primaryImage
 *
 * Everything updates live from the values currently typed into the form.
 */
export function SeoPreview({
  title,
  slug,
  seoTitle,
  seoDescription,
  shortDescription,
  socialTitle,
  socialDescription,
  socialImage,
  primaryImage,
}: {
  title: string;
  slug: string;
  seoTitle: string;
  seoDescription: string;
  /** Plain-text projection of the (possibly rich) short description. */
  shortDescription: string;
  socialTitle: string;
  socialDescription: string;
  socialImage: string;
  primaryImage: string | null;
}) {
  const effectiveTitle = seoTitle.trim() || title.trim() || 'Product title';
  const effectiveDescription = seoDescription.trim() || shortDescription.trim() || 'Add an SEO description or a short description — search engines will show one of them here.';
  const effectiveSlug = slug.trim() || 'product-slug';
  const effectiveSocialTitle = socialTitle.trim() || seoTitle.trim() || title.trim() || 'Product title';
  const effectiveSocialDescription = socialDescription.trim() || seoDescription.trim() || shortDescription.trim() || 'The social preview description comes from the social, SEO or short description.';
  const effectiveSocialImage = socialImage.trim() || primaryImage || null;

  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="seo-preview">
      {/* Search-result style preview */}
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Search result preview</p>
        <div className="rounded-lg border bg-background p-3" aria-label="Search result preview">
          <p className="truncate text-sm text-primary">{effectiveTitle}</p>
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            <Globe className="size-3 shrink-0" aria-hidden />
            /products/{effectiveSlug}
          </p>
          <p className="line-clamp-2 text-xs text-muted-foreground">{effectiveDescription}</p>
        </div>
        <p className="text-xs text-muted-foreground">
          {seoTitle.trim() ? 'Using the SEO title.' : 'SEO title is empty — the product title is used, exactly as the public catalogue does.'}
        </p>
      </div>

      {/* Social-sharing preview */}
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Social sharing preview</p>
        <div className="overflow-hidden rounded-lg border bg-background" aria-label="Social sharing preview">
          {effectiveSocialImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={effectiveSocialImage} alt="" className="h-28 w-full border-b object-cover" />
          ) : (
            <div className="flex h-28 w-full items-center justify-center border-b bg-muted/40 text-xs text-muted-foreground">
              No image — the primary product image is used when the social image is empty
            </div>
          )}
          <div className="space-y-0.5 p-2.5">
            <p className="truncate text-sm font-medium">{effectiveSocialTitle}</p>
            <p className="line-clamp-2 text-xs text-muted-foreground">{effectiveSocialDescription}</p>
            <p className="truncate text-xs uppercase tracking-wide text-muted-foreground">/products/{effectiveSlug}</p>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Empty social fields fall back to the SEO values, then the product’s own — the same fallbacks the storefront uses.
        </p>
      </div>
    </div>
  );
}
