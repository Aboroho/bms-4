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
import { activateProductAction, deactivateProductAction, duplicateProductAction } from '@/features/catalogue/server/actions';

/**
 * Row actions on the Product List.
 *
 * Duplicate is a DIRECT action: one click creates the duplicated product
 * record (inactive, fresh SKUs and barcodes) without any separate page or
 * URL, and the user stays on the list with a success/failure notification.
 * Activate/Deactivate manage the existing ACTIVE/INACTIVE record status —
 * inactive products are only ever visible on this list, so their management
 * actions live here.
 */
export function ProductRowActions({
  productId,
  title,
  status,
  canCreate,
  canArchive,
  canRestore,
}: {
  productId: string;
  title: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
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

  const duplicate = () =>
    run(async () => {
      const result = await duplicateProductAction({ productId });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${title}” duplicated as inactive.`);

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
