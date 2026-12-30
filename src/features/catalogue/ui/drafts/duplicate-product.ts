'use client';

import { toast } from 'sonner';

import { getProductDuplicationSourceAction } from '@/features/catalogue/server/actions';
import { buildProductDraft } from '@/features/catalogue/domain/product-draft';
import { saveProductDraft } from '@/features/catalogue/ui/drafts/product-draft-store';

/**
 * Browser-side duplication that lands in a NEW tab without losing the draft to
 * popup blocking.
 *
 * `window.open` runs synchronously inside the user interaction (the click), so
 * the browser treats the later navigation of that tab as user-initiated — the
 * async duplication work (fetch source → build draft → store in IndexedDB)
 * happens after the tab already exists. If anything fails, the blank tab is
 * closed again; if the browser refused the tab (open() returned null), the
 * draft is still stored and the caller offers an explicit fallback link
 * instead of silently navigating the original tab away.
 */
export async function duplicateProductToNewTab(options: {
  productId: string;
  title: string;
  /** Drafts are namespaced per user. */
  userId: string;
  /** Navigation for the fallback link (router.push) — never called automatically. */
  navigate: (url: string) => void;
}): Promise<void> {
  // Claim the tab inside the gesture, before any await.
  const tab = typeof window !== 'undefined' ? window.open(undefined, '_blank') : null;

  const result = await getProductDuplicationSourceAction({ productId: options.productId });
  if (!result.ok) {
    tab?.close();
    toast.error(result.error);
    return;
  }
  try {
    const draft = buildProductDraft(result.data, { userId: options.userId });
    await saveProductDraft(draft);
    const url = `/products/new?draft=${encodeURIComponent(draft.draftId)}`;
    if (tab && !tab.closed) {
      tab.location.href = url;
      toast.success(`Draft created from “${options.title}”. Nothing is saved until you create the product.`);
    } else if (tab) {
      // The user closed the blank tab while the draft was building — keep the
      // draft and offer the link; never navigate the original tab silently.
      toast.success(`Draft created from “${options.title}”.`, {
        action: { label: 'Open draft form', onClick: () => options.navigate(url) },
      });
    } else {
      // Popup blocked: the draft is safe in IndexedDB; offer an explicit link.
      toast.success(`Draft created from “${options.title}”. Nothing is saved until you create the product.`, {
        description: 'The new tab was blocked by the browser.',
        action: { label: 'Open draft form', onClick: () => options.navigate(url) },
        duration: 15_000,
      });
    }
  } catch {
    tab?.close();
    toast.error('This browser could not store the draft. Check that site storage is allowed and try again.');
  }
}
