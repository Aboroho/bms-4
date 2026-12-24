'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { FileClock, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { draftTitle } from '@/features/catalogue/domain/product-draft';
import { deleteProductDraft, listProductDrafts } from '@/features/catalogue/ui/drafts/product-draft-store';
import type { ProductDraft } from '@/features/catalogue/domain/product-draft';

/**
 * Resume banner for browser-only duplication drafts.
 *
 * Drafts live in this browser's IndexedDB, namespaced by the signed-in user.
 * Reloading the page, closing the tab or coming back tomorrow keeps them; they
 * are removed only when the product is created or when the person discards
 * them here. Nothing about a draft ever reaches the server.
 */
export function ProductDraftResume({ userId, canCreate }: { userId: string; canCreate: boolean }) {
  const router = useRouter();
  const [drafts, setDrafts] = React.useState<ProductDraft[]>([]);

  const reload = React.useCallback(async () => {
    if (!canCreate || !userId) {
      setDrafts([]);
      return;
    }
    try {
      setDrafts(await listProductDrafts(userId));
    } catch {
      setDrafts([]);
    }
  }, [canCreate, userId]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  if (!canCreate || drafts.length === 0) return null;

  const discard = async (draftId: string) => {
    await deleteProductDraft(userId, draftId);
    toast.success('Draft discarded. Nothing was created.');
    await reload();
  };

  return (
    <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3">
      <div className="flex items-start gap-2">
        <FileClock className="mt-0.5 size-4 shrink-0 text-sky-600" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {drafts.length === 1 ? 'You have 1 unsaved product draft' : `You have ${drafts.length} unsaved product drafts`} in this browser
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Duplicated products are drafts until you save them. Nothing here exists in the catalogue yet.
          </p>
          <ul className="mt-2 space-y-1.5">
            {drafts.slice(0, 5).map((draft) => (
              <li key={draft.draftId} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 truncate font-medium">{draftTitle(draft)}</span>
                <span className="font-mono text-xs text-muted-foreground">{draft.values.baseSku || '—'}</span>
                <span className="text-xs text-muted-foreground">from “{draft.sourceProductTitle}”</span>
                <span className="ml-auto flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => router.push(`/products/new?draft=${encodeURIComponent(draft.draftId)}`)}>
                    Resume
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void discard(draft.draftId)} aria-label={`Discard draft of ${draftTitle(draft)}`}>
                    <Trash2 className="size-4" />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
