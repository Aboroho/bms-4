'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Copy, ExternalLink, MoreHorizontal, PauseCircle, PlayCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { activateProductAction, deactivateProductAction, getProductDuplicationSourceAction } from '@/features/catalogue/server/actions';
import { buildProductDraft } from '@/features/catalogue/domain/product-draft';
import { saveProductDraft } from '@/features/catalogue/ui/drafts/product-draft-store';

/**
 * Row actions on the Product List.
 *
 * **Duplicate is browser-only.** Clicking it reads the product's catalogue data
 * and writes a *draft* into this browser's IndexedDB — nothing is created in
 * the database. The person is then taken to the existing product creation form
 * with the draft prefilled, and the record is written only when they submit it.
 * That is why Duplicate navigates away instead of staying on the list.
 *
 * Activate/Deactivate manage the existing ACTIVE/INACTIVE record status —
 * inactive products are only ever visible on this list, so their management
 * actions live here.
 */
export function ProductRowActions({
  productId,
  title,
  status,
  userId,
  canCreate,
  canArchive,
  canRestore,
}: {
  productId: string;
  title: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  /** Drafts are namespaced by user, so the list passes the signed-in user's id. */
  userId: string;
  /** May duplicate/create products (products.create). */
  canCreate: boolean;
  /** May make products unavailable (products.archive) — gates Deactivate. */
  canArchive: boolean;
  /** May make products available again (products.restore) — gates Activate. */
  canRestore: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  const run = (action: () => Promise<{ ok: boolean; error?: string }>, success: string) => {
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        toast.success(success);
        router.refresh();
      } else {
        toast.error(result.error ?? 'Something went wrong.');
      }
    });
  };

  /*
   * Duplication: fetch the source, build a draft, store it, open the create
   * form. A failure anywhere here leaves the catalogue untouched — no record is
   * created at any point in this flow.
   */
  const duplicate = () => {
    startTransition(async () => {
      const result = await getProductDuplicationSourceAction({ productId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      try {
        const draft = buildProductDraft(result.data, { userId });
        await saveProductDraft(draft);
        toast.success(`Draft created from “${title}”. Nothing is saved until you create the product.`);
        router.push(`/products/new?draft=${encodeURIComponent(draft.draftId)}`);
      } catch {
        toast.error('This browser could not store the draft. Check that site storage is allowed and try again.');
      }
    });
  };

  const deactivate = () =>
    run(async () => {
      const result = await deactivateProductAction({ productId });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${title}” is now inactive.`);

  const activate = () =>
    run(async () => {
      const result = await activateProductAction({ productId });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${title}” is now active.`);

  const showDuplicate = canCreate;
  const showDeactivate = canArchive && status === 'ACTIVE';
  const showActivate = canRestore && status === 'INACTIVE';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Actions for ${title}`} disabled={pending} className="shrink-0">
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild>
          <Link href={`/products/${productId}`}>
            <ExternalLink className="size-4" /> Open
          </Link>
        </DropdownMenuItem>
        {showDuplicate || showDeactivate || showActivate ? <DropdownMenuSeparator /> : null}
        {showDuplicate ? (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              duplicate();
            }}
          >
            <Copy className="size-4" /> Duplicate
          </DropdownMenuItem>
        ) : null}
        {showDeactivate ? (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              deactivate();
            }}
          >
            <PauseCircle className="size-4" /> Deactivate
          </DropdownMenuItem>
        ) : null}
        {showActivate ? (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              activate();
            }}
          >
            <PlayCircle className="size-4" /> Activate
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
