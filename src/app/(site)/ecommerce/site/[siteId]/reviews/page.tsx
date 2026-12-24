import type { Metadata } from 'next';
import Link from 'next/link';
import { CmsReviewsModeration, type AdminReviewRow } from '@/features/ecommerce/ui/cms/reviews-moderation';
import { getEcommerceSiteAdmin, listEcommerceReviewsAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Reviews' };

/**
 * Reviews: moderation of customer reviews for this site. Only approved reviews
 * are returned by the public API, and every query is scoped to this site — a
 * review written on one site is invisible to another.
 */
export default async function SiteReviewsPage({ params, searchParams }: { params: Promise<{ siteId: string }>; searchParams: Promise<{ status?: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const query = await searchParams;
  const status = query.status === 'PENDING' || query.status === 'APPROVED' || query.status === 'REJECTED' ? query.status : undefined;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, result] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    listEcommerceReviewsAdmin(user, siteId, { status }),
  ]);
  const rows: AdminReviewRow[] = result.reviews.map((review) => ({
    id: review.id, rating: review.rating, title: review.title, body: review.body,
    authorName: review.authorName, verifiedPurchase: review.verifiedPurchase, status: review.status,
    moderatedByName: review.moderatedByName, rejectionReason: review.rejectionReason,
    createdAt: review.createdAt, product: review.product,
  }));
  const base = `/ecommerce/site/${site.id}/reviews`;

  return <div>
    <SitePageHeader title="Reviews" description="Moderate the product reviews submitted on this site. Only approved reviews are exposed to the storefront." />
    <div className="space-y-4">
      <nav aria-label="Review status filter" className="flex flex-wrap gap-2 text-sm">
        {([['All', undefined], ['Pending', 'PENDING'], ['Approved', 'APPROVED'], ['Rejected', 'REJECTED']] as Array<[string, string | undefined]>).map(([label, value]) => <Link key={label} href={value ? `${base}?status=${value}` : base} aria-current={status === value ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 ${status === value ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>{label}</Link>)}
      </nav>
      <CmsReviewsModeration siteId={site.id} reviews={rows} status={status ?? 'ALL'} canManage={canManage} />
      <p className="text-xs text-muted-foreground">{result.pagination.total} review(s) in this view. A review is marked “verified purchase” only when the API matched the signed-in customer to a delivered order for that product on this site.</p>
    </div>
  </div>;
}
