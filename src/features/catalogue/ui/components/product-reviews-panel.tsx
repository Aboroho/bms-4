import Link from 'next/link';
import { ExternalLink, MessageSquare, Star } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import type { ProductReviewsAcrossSites } from '@/features/ecommerce/server';

/**
 * Reviews tab of the product details page.
 *
 * Every product may be published on several storefronts, and each storefront
 * owns its reviews — so this panel renders one fully separated section PER
 * SITE. Ratings, counts, distribution and the review list inside a section
 * are scoped to exactly that (product, site) pair; nothing is combined
 * across sites and no moderation information from one site appears in
 * another's context. The public figures shown per site (average, count,
 * distribution) are computed from approved reviews only — the same rule the
 * storefront API applies. Pending/rejected entries and per-status counts are
 * moderation state, visible here because the page only renders this panel
 * after a server-side `ecommerce.view` check. Moderation itself happens on
 * the existing per-site CMS reviews page, linked from every section.
 */
export function ProductReviewsPanel({ data }: { data: ProductReviewsAcrossSites }) {
  if (data.sites.length === 0) {
    return (
      <EmptyState
        icon={MessageSquare}
        title="This product is not on any storefront yet"
        description="Reviews are collected per storefront. Publish this product to an ecommerce site and its reviews will appear here, separated by site."
      />
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Reviews are strictly per storefront: each section below belongs to exactly one site and figures are never combined across sites. Shoppers only
        ever see approved reviews — pending and rejected entries are moderation state shown to staff.
      </p>
      {data.sites.map((section) => (
        <Card key={section.site.id}>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div className="min-w-0 space-y-1">
              <CardTitle className="text-base">{section.site.name}</CardTitle>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">/{section.site.slug}</Badge>
                <Badge variant={section.site.isActive ? 'outline' : 'muted'}>{section.site.isActive ? 'Site active' : 'Site inactive'}</Badge>
                <Badge variant={section.site.isPublished ? 'outline' : 'muted'}>
                  {section.site.isPublished ? 'Product published' : 'Not published'}
                </Badge>
              </div>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href={section.moderationPath}>
                <ExternalLink className="size-3.5" /> Moderate on this site
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Public figures for THIS site — approved reviews only. */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border p-3">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Average rating (approved only)</p>
                <p className="mt-1 flex items-center gap-1.5 text-xl font-semibold tabular-nums">
                  {section.publicSummary.approvedCount > 0 ? section.publicSummary.averageRating.toFixed(2) : '—'}
                  <Star className="size-4 fill-current text-amber-500" aria-hidden />
                </p>
                <p className="text-xs text-muted-foreground">{section.publicSummary.approvedCount} approved review(s)</p>
              </div>
              <div className="rounded-lg border p-3 sm:col-span-2">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Rating distribution (approved only)</p>
                <div className="mt-1.5 space-y-1">
                  {(['5', '4', '3', '2', '1'] as const).map((star) => {
                    const count = section.publicSummary.breakdown[star];
                    const max = Math.max(section.publicSummary.approvedCount, 1);
                    return (
                      <div key={star} className="flex items-center gap-2 text-xs">
                        <span className="w-6 shrink-0 tabular-nums">{star}★</span>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.round((count / max) * 100)}%` }} />
                        </div>
                        <span className="w-8 shrink-0 text-right tabular-nums text-muted-foreground">{count}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Moderation state — staff only, this site only. */}
            <div className="flex flex-wrap gap-1.5 text-xs">
              <Badge variant="warning">{section.statusCounts.pending} pending</Badge>
              <Badge variant="outline">{section.statusCounts.approved} approved</Badge>
              <Badge variant="destructive">{section.statusCounts.rejected} rejected</Badge>
            </div>

            {section.reviews.length === 0 ? (
              <p className="text-sm text-muted-foreground">No reviews for this product on this site yet.</p>
            ) : (
              <ul className="space-y-2">
                {section.reviews.map((review) => (
                  <li key={review.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-0.5" aria-label={`${review.rating} of 5 stars`}>
                          {Array.from({ length: 5 }, (_, index) => (
                            <Star key={index} className={`size-3.5 ${index < review.rating ? 'fill-current text-amber-500' : 'text-muted-foreground/40'}`} aria-hidden />
                          ))}
                        </span>
                        {review.title ? <span className="truncate text-sm font-medium">{review.title}</span> : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {review.verifiedPurchase ? <Badge variant="outline">Verified purchase</Badge> : null}
                        <Badge
                          variant={review.status === 'APPROVED' ? 'outline' : review.status === 'PENDING' ? 'warning' : 'destructive'}
                        >
                          {review.status === 'APPROVED' ? 'Approved' : review.status === 'PENDING' ? 'Pending' : 'Rejected'}
                        </Badge>
                      </div>
                    </div>
                    <p className="mt-1.5 whitespace-pre-line break-words text-sm text-muted-foreground">{review.body}</p>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {review.authorName} · {new Date(review.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
