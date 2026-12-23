import type { Metadata } from 'next';
import Link from 'next/link';
import { CmsReviewsModeration, type AdminReviewRow } from '@/features/ecommerce/ui/cms/reviews-moderation';
import { getEcommerceSiteAdmin, listEcommerceReviewsAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · Reviews' };

type PageContext = { params: Promise<{ siteId: string }>; searchParams: Promise<{ status?: string }> };

/** Review moderation (§5). */
export default async function CmsReviewsPage({ params, searchParams }: PageContext) {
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
  const base = `/cms/${site.id}/reviews`;
  return <div className="space-y-4">
    <nav aria-label="Review status filter" className="flex flex-wrap gap-2 text-sm">
      {[['All', undefined], ['Pending', 'PENDING'], ['Approved', 'APPROVED'], ['Rejected', 'REJECTED']].map(([label, value]) => <Link key={label} href={value ? `${base}?status=${value}` : base} className={`rounded-md border px-3 py-1.5 ${(status ?? undefined) === value ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>{label}</Link>)}
    </nav>
    <CmsReviewsModeration siteId={site.id} reviews={rows} status={status ?? 'ALL'} canManage={canManage} />
    <p className="text-xs text-muted-foreground">{result.pagination.total} review(s) in this view.</p>
  </div>;
}
