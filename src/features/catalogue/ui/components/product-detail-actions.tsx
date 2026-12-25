'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  Archive,
  ArchiveRestore,
  MoreHorizontal,
  PauseCircle,
  Pencil,
  PlayCircle,
  SlidersHorizontal,
  Tag,
  Trash2,
  TrendingDown,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { productLifecycleActions, type ProductLifecycleActionId } from '@/features/catalogue/domain/product-lifecycle-actions';
import {
  activateProductAction,
  archiveProductAction,
  deactivateProductAction,
  deleteProductAction,
  restoreProductAction,
} from '@/features/catalogue/server/actions';
import { ClassificationDialog, ProductPricingDialog, StockPolicyDialog } from './quick-edit-dialogs';

/**
 * The product's actions, in one three-dot menu in the page header.
 *
 * They used to be split across two places that disagreed: an Edit button in the
 * header AND an "Edit product" button in the overview below Add to Cart, next to
 * Classification, Pricing and Stock Policy; while Archive and Restore sat in the
 * header as separate buttons. The same page offered two ways to do one thing and
 * four different visual weights for comparable actions.
 *
 * Everything now lives here, in the header, once:
 *
 *   • Edit product          — the only Edit entry on the page
 *   • Classification, Pricing, Stock policy — the quick actions from below Add
 *                             to Cart, opened through the same dialogs as before
 *   • Activate / Deactivate / Restore / Archive — from the shared lifecycle rule
 *   • Delete                — destructive, separated, and only when the server
 *                             has already confirmed the product is eligible
 *
 * Every entry keeps the permission it had. Hiding an entry is a convenience,
 * never the authorization: each server action re-checks, and the delete command
 * re-counts its blockers inside the transaction.
 *
 * The three quick-edit dialogs are built HERE, from plain data, rather than being
 * passed in as elements by the page. The page is a Server Component and these
 * dialogs are Client Components, and their `trigger` is a FUNCTION — which React
 * cannot serialise across that boundary, so passing them in from the server
 * threw "Functions cannot be passed directly to Client Components" on every
 * render and the three menu rows never appeared at all. The page now sends only
 * serialisable props and this component constructs the triggers itself, which is
 * client-to-client and therefore fine.
 */
export function ProductDetailActions({
  productId,
  productTitle,
  status,
  canEdit,
  canEditPricing,
  canEditStockPolicy,
  canArchive,
  canRestore,
  canDelete,
  deleteBlockers,
  /** Plain data for the quick-edit dialogs — never functions or elements. */
  classification,
  pricing,
  stockPolicy,
}: {
  productId: string;
  productTitle: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  canEdit: boolean;
  canEditPricing: boolean;
  canEditStockPolicy: boolean;
  canArchive: boolean;
  canRestore: boolean;
  canDelete: boolean;
  deleteBlockers: string[];
  /** Current values the existing Classification dialog needs. */
  classification: {
    categoryId: string;
    brandId: string | null;
    isFeatured: boolean;
    categories: Array<{ id: string; name: string }>;
    brands: Array<{ id: string; name: string }>;
  };
  /** Current values the existing Pricing dialog needs. */
  pricing: { sellingPrice: string; discountPrice: string | null; variantCount: number };
  /** Current values the existing Stock policy dialog needs. */
  stockPolicy: { lowStockThreshold: string };
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);

  const lifecycle = productLifecycleActions(status, { canArchive, canRestore });
  const has = (id: ProductLifecycleActionId) => lifecycle.some((action) => action.id === id);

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

  const activate = () =>
    run(async () => {
      const result = await activateProductAction({ productId });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${productTitle}” is now active.`);

  const deactivate = () =>
    run(async () => {
      const result = await deactivateProductAction({ productId });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${productTitle}” is now inactive.`);

  const restore = () =>
    run(async () => {
      const result = await restoreProductAction({ productId });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${productTitle}” is restored to the active catalogue.`);

  const archive = (reason: string) =>
    run(async () => {
      const result = await archiveProductAction({ productId, reason });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    }, `“${productTitle}” is archived.`);

  const hasQuickActions = canEdit;
  const hasLifecycle = lifecycle.length > 0;
  const hasDestructive = canDelete;

  if (!canEdit && !hasQuickActions && !hasLifecycle && !hasDestructive) return null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon-sm" variant="outline" aria-label={`Actions for ${productTitle}`} disabled={pending}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {/* The single Edit entry for this page. */}
          {canEdit ? (
            <DropdownMenuItem asChild>
              <Link href={`/products/${productId}/edit`}>
                <Pencil className="size-4" /> Edit product
              </Link>
            </DropdownMenuItem>
          ) : null}

          {/* The quick actions that used to sit below Add to Cart. Each keeps
              its own permission gate, and each dialog is rendered here on the
              client with a client-side `trigger` function. */}
          {hasQuickActions || canEditPricing || canEditStockPolicy ? <DropdownMenuSeparator /> : null}
          {hasQuickActions ? (
            <div className="contents">
              <ClassificationDialog
                productId={productId}
                categoryId={classification.categoryId}
                brandId={classification.brandId}
                isFeatured={classification.isFeatured}
                categories={classification.categories}
                brands={classification.brands}
                trigger={(openDialog) => (
                  <QuickActionMenuItem icon={<Tag className="size-4" />} label="Classification" openDialog={openDialog} />
                )}
              />
            </div>
          ) : null}
          {canEditPricing ? (
            <div className="contents">
              <ProductPricingDialog
                productId={productId}
                sellingPrice={pricing.sellingPrice}
                discountPrice={pricing.discountPrice}
                variantCount={pricing.variantCount}
                trigger={(openDialog) => (
                  <QuickActionMenuItem icon={<TrendingDown className="size-4" />} label="Pricing" openDialog={openDialog} />
                )}
              />
            </div>
          ) : null}
          {canEditStockPolicy ? (
            <div className="contents">
              <StockPolicyDialog
                productId={productId}
                lowStockThreshold={stockPolicy.lowStockThreshold}
                trigger={(openDialog) => (
                  <QuickActionMenuItem
                    icon={<SlidersHorizontal className="size-4" />}
                    label="Stock policy"
                    openDialog={openDialog}
                  />
                )}
              />
            </div>
          ) : null}

          {/* Lifecycle, from the same rule the Product List uses. */}
          {hasLifecycle ? <DropdownMenuSeparator /> : null}
          {has('activate') ? (
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                activate();
              }}
            >
              <PlayCircle className="size-4" /> Activate
            </DropdownMenuItem>
          ) : null}
          {has('deactivate') ? (
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                deactivate();
              }}
            >
              <PauseCircle className="size-4" /> Deactivate
            </DropdownMenuItem>
          ) : null}
          {has('restore') ? (
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                restore();
              }}
            >
              <ArchiveRestore className="size-4" /> Restore
            </DropdownMenuItem>
          ) : null}

          {/* Destructive actions, kept apart from everything reversible. */}
          {has('archive') || hasDestructive ? <DropdownMenuSeparator /> : null}
          {has('archive') ? (
            <DropdownMenuItem
              onSelect={() => setArchiveOpen(true)}
              className="text-destructive focus:text-destructive"
            >
              <Archive className="size-4" /> Archive
            </DropdownMenuItem>
          ) : null}
          {hasDestructive ? (
            <DropdownMenuItem onSelect={() => setDeleteOpen(true)} className="text-destructive focus:text-destructive">
              <Trash2 className="size-4" /> Delete permanently
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={`Archive “${productTitle}”?`}
        description="The product and its stock items stop appearing in pickers. History, orders and stock movements are kept intact."
        effects={<p>Archiving never deletes inventory records or financial history.</p>}
        confirmLabel="Archive product"
        requireReason
        reasonLabel="Reason for archiving"
        loading={pending}
        onConfirm={(reason) => {
          setArchiveOpen(false);
          archive(reason);
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Permanently delete “${productTitle}”?`}
        description="This cannot be undone. The product and its variants are removed."
        effects={
          deleteBlockers.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {deleteBlockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          ) : (
            <p>This product has no stock or sales history blocking deletion.</p>
          )
        }
        confirmLabel="Delete permanently"
        tone="destructive"
        loading={pending}
        onConfirm={() => {
          setDeleteOpen(false);
          startTransition(async () => {
            const result = await deleteProductAction({ productId });
            if (result.ok) {
              toast.success('Product deleted.');
              router.push('/products');
              router.refresh();
            } else {
              toast.error(result.error);
            }
          });
        }}
      />
    </>
  );
}

/** A menu row that opens one of the existing quick-edit dialogs. */
export function QuickActionMenuItem({
  icon,
  label,
  openDialog,
}: {
  icon: React.ReactNode;
  label: string;
  openDialog: () => void;
}) {
  return (
    <DropdownMenuItem onSelect={() => openDialog()}>
      {icon} {label}
    </DropdownMenuItem>
  );
}
