'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { moderateEcommerceReviewAction, deleteEcommerceReviewAction } from '@/features/ecommerce/server/cms-actions';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

export type AdminReviewRow = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  verifiedPurchase: boolean;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  moderatedByName: string | null;
  rejectionReason: string | null;
  createdAt: string;
  product: { id: string; title: string };
};

/** Review moderation queue: approve, reject (with reason) and delete (§5). */
export function CmsReviewsModeration({ siteId, reviews, status, canManage }: { siteId: string; reviews: AdminReviewRow[]; status: 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  const moderate = (review: AdminReviewRow, decision: 'APPROVED' | 'REJECTED') => {
    let rejectionReason: string | undefined;
    if (decision === 'REJECTED') {
      rejectionReason = window.prompt('Optional rejection reason (internal, max 300 characters):') ?? undefined;
      if (rejectionReason !== undefined && rejectionReason.length > 300) { toast.error('Rejection reason must be at most 300 characters.'); return; }
    }
    startTransition(async () => {
      const result = await moderateEcommerceReviewAction({ siteId, reviewId: review.id, status: decision, ...(rejectionReason ? { rejectionReason } : {}) });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(decision === 'APPROVED' ? 'Review approved — it is now public.' : 'Review rejected.');
      router.refresh();
    });
  };

  const remove = (review: AdminReviewRow) => {
    if (!window.confirm('Permanently delete this review?')) return;
    startTransition(async () => {
      const result = await deleteEcommerceReviewAction({ siteId, reviewId: review.id });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Review deleted.');
      router.refresh();
    });
  };

  return <SectionCard title={`Reviews${status !== 'ALL' ? ` · ${status.toLowerCase()}` : ''}`} description="Only approved reviews are public and counted in rating summaries. Verified purchase badges are derived server-side from delivered order items.">
    {reviews.length ? <div className="space-y-3">
      {reviews.map((review) => <div key={review.id} className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{'★'.repeat(review.rating)}{'☆'.repeat(5 - review.rating)}</strong>
            <span className="text-sm">{review.product.title}</span>
            <Badge variant={review.status === 'APPROVED' ? 'default' : review.status === 'REJECTED' ? 'destructive' : 'secondary'}>{review.status}</Badge>
            {review.verifiedPurchase ? <Badge variant="outline">Verified purchase</Badge> : null}
          </div>
          <span className="text-xs text-muted-foreground">{new Date(review.createdAt).toLocaleString()}</span>
        </div>
        <p className="mt-2 text-sm">{review.title ? <strong>{review.title} — </strong> : null}{review.body}</p>
        <p className="mt-1 text-xs text-muted-foreground">By {review.authorName}{review.moderatedByName ? ` · moderated by ${review.moderatedByName}` : ''}{review.rejectionReason ? ` · reason: ${review.rejectionReason}` : ''}</p>
        {canManage ? <div className="mt-2 flex flex-wrap gap-2">
          {review.status !== 'APPROVED' ? <Button type="button" size="sm" variant="outline" onClick={() => moderate(review, 'APPROVED')} disabled={pending}>Approve</Button> : null}
          {review.status !== 'REJECTED' ? <Button type="button" size="sm" variant="outline" onClick={() => moderate(review, 'REJECTED')} disabled={pending}>Reject</Button> : null}
          <Button type="button" size="sm" variant="outline" className="text-destructive" onClick={() => remove(review)} disabled={pending}>Delete</Button>
        </div> : null}
      </div>)}
    </div> : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No reviews in this view.</p>}
  </SectionCard>;
}
