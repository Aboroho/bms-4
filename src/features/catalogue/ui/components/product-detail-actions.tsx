'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  Archive,
  ArchiveRestore,
  Copy,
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
import { duplicateProductToNewTab } from '@/features/catalogue/ui/drafts/duplicate-product';
import { ClassificationDialog, ProductPricingDialog, StockPolicyDialog } from './quick-edit-dialogs';

/**
 * The product's actions, as a PRIMARY action bar plus a three-dot context menu.
 *
 * The frequent actions sit directly in the page header as buttons — Edit,
 * Activate/Deactivate (Restore for archived products) and Duplicate — because
 * they are the everyday actions and were buried in a menu. The three-dot menu
 * keeps the secondary ones: Delete permanently, Archive, and the quick-edit
 * dialogs (Classification, Pricing, Stock policy).
 *
 * Permissions are unchanged and everywhere the same:
 *   • Edit          — the detail page/edit route's gate (any partial-edit perm)
 *   • Activate      — products.restore (via the shared lifecycle rule)
 *   • Deactivate    — products.archive (via the shared lifecycle rule)
 *   • Restore       — products.restore (archived products only)
 *   • Duplicate     — products.create, using the SAME browser draft workflow as
 *                     the product list: duplication source -> IndexedDB draft ->
 *                     /products/new?draft=… in a NEW tab. No server-side copy.
 *   • Delete        — products.delete AND a server-confirmed eligibility check
 *
 * Hiding an entry is a convenience, never the authorization: each server action
 * re-checks, and the delete command re-counts its blockers inside the
 * transaction. Super Administrator visibility is unchanged.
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
  userId,
  canEdit,
  canCreate,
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
  /** Drafts are namespaced per user; the page passes the signed-in user's id. */
  userId: string;
  canEdit: boolean;
  /** May duplicate/create products (products.create). */
  canCreate: boolean;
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

  /** Duplicate via the shared IndexedDB draft workflow, in a NEW tab. */
  const duplicate = () => {
    startTransition(async () => {
      await duplicateProductToNewTab({ productId, title: productTitle, userId, navigate: (url) => router.push(url) });
    });
  };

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
  const hasDestructive = canDelete;
  const hasMenu = has('archive') || hasDestructive || hasQuickActions || canEditPricing || canEditStockPolicy;

  if (!canEdit && !canCreate && !hasMenu && !lifecycle.length) return null;

  /*
   * The primary action bar (direct buttons) and the three-dot menu for
   * everything secondary. On phones the bar wraps; buttons use compact
   * sizing so all three primary actions stay reachable without horizontal
   * scrolling, and the menu keeps the destructive/secondary entries.
   */
  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-1.5" data-testid="product-action-bar">
        {canEdit ? (
          <Button asChild size="sm" variant="outline">
            <Link href={`/products/${productId}/edit`}>
              <Pencil className="size-4" /> Edit
            </Link>
          </Button>
        ) : null}
        {/* Lifecycle: Activate/Deactivate for live products, Restore for an
            archived one — always the shared lifecycle rule. */}
        {has('deactivate') ? (
          <Button type="button" size="sm" variant="outline" onClick={deactivate} disabled={pending}>
            <PauseCircle className="size-4" /> Deactivate
          </Button>
        ) : null}
        {has('activate') ? (
          <Button type="button" size="sm" variant="outline" onClick={activate} disabled={pending}>
            <PlayCircle className="size-4" /> Activate
          </Button>
        ) : null}
        {has('restore') ? (
          <Button type="button" size="sm" variant="outline" onClick={restore} disabled={pending}>
            <ArchiveRestore className="size-4" /> Restore
          </Button>
        ) : null}
        {canCreate ? (
          <Button type="button" size="sm" variant="outline" onClick={() => duplicate()} disabled={pending}>
            <Copy className="size-4" /> Duplicate
          </Button>
        ) : null}
        {hasMenu ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={`More actions for ${productTitle}`} disabled={pending}>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {/* The quick actions that used to sit below Add to Cart. Each keeps
                  its own permission gate, and each dialog is rendered here on the
                  client with a client-side `trigger` function. */}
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

              {/* Destructive actions, kept apart from everything reversible. */}
              {hasQuickActions || canEditPricing || canEditStockPolicy ? <DropdownMenuSeparator /> : null}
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
        ) : null}
      </div>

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
