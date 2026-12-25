'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { deleteProductAction } from '@/features/catalogue/server/actions';
import type { ProductDeletionBlocker } from '@/features/catalogue/domain/product-deletion';

/**
 * Permanent deletion of one product, for users holding `products.delete`.
 *
 * The control is only rendered when the caller both holds the permission AND
 * the product is eligible, so an ineligible product never shows a Delete button
 * that would fail. When it IS blocked, `ProductDeletionBlockedNote` explains
 * what is protecting the product and points at Archive instead — a person can
 * act on that, unlike a silent absence.
 *
 * Confirmation is deliberate: the product's own SKU must be typed, and the
 * server checks it again. Deletion is irreversible; archive is offered in the
 * same dialog for anyone who does not actually want that.
 */
export function ProductDeleteAction({
  productId,
  productTitle,
  baseSku,
  blockers,
  onDeleted,
  size = 'sm',
  variant = 'destructive-outline',
}: {
  productId: string;
  productTitle: string;
  baseSku: string;
  /** Blockers as read on the server. Non-empty means the control renders nothing. */
  blockers: ProductDeletionBlocker[];
  /** Called after a successful delete, before the route refresh. */
  onDeleted?: () => void;
  size?: 'sm' | 'default';
  variant?: 'destructive-outline' | 'ghost';
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [confirmation, setConfirmation] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  if (blockers.length > 0) return null;

  const confirmed = confirmation.trim().toLowerCase() === baseSku.trim().toLowerCase();

  const submit = () => {
    startTransition(async () => {
      const result = await deleteProductAction({ productId, confirmation: confirmation.trim(), reason: reason.trim() || undefined });
      if (result.ok) {
        toast.success(`“${productTitle}” was permanently deleted.`);
        setOpen(false);
        onDeleted?.();
        router.push('/products');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant === 'ghost' ? 'ghost' : 'outline'}
        className={variant === 'ghost' ? 'text-destructive hover:text-destructive' : 'border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive'}
        onClick={() => {
          setConfirmation('');
          setReason('');
          setOpen(true);
        }}
      >
        <Trash2 className="size-4" /> Delete
      </Button>

      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        mobileDefaultHeight={0.72}
        maxWidth="max-w-lg"
        title={`Permanently delete “${productTitle}”?`}
        description="This cannot be undone."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" onClick={submit} disabled={!confirmed || pending} loading={pending}>
              <Trash2 className="size-4" /> Delete permanently
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <p className="font-medium text-destructive">This permanently removes the product.</p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
              <li>Its images, specifications, tags, attributes, variants and stock item records are deleted with it.</li>
              <li>It cannot be recovered afterwards, and it will disappear from every list and picker.</li>
              <li>Archiving is the reversible alternative — it hides the product and keeps all history.</li>
            </ul>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`delete-confirm-${productId}`}>
              Type the product SKU <span className="font-mono font-semibold">{baseSku}</span> to confirm
            </Label>
            <Input
              id={`delete-confirm-${productId}`}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              placeholder={baseSku}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`delete-reason-${productId}`}>Reason (optional)</Label>
            <Input
              id={`delete-reason-${productId}`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. created by mistake"
              maxLength={500}
            />
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}

/**
 * Why a product cannot be deleted, for someone who *could* delete products.
 *
 * Shown instead of a Delete button when the product has protected history, so
 * the reason is visible rather than the action simply missing.
 */
export function ProductDeletionBlockedNote({
  productTitle,
  blockers,
  className,
}: {
  productTitle: string;
  blockers: ProductDeletionBlocker[];
  className?: string;
}) {
  if (blockers.length === 0) return null;
  return (
    <div className={className}>
      <p className="text-sm font-medium">“{productTitle}” cannot be permanently deleted.</p>
      <p className="mt-1 text-sm text-muted-foreground">
        It is still referenced by {blockers.map((blocker) => blocker.label).join('; ')}. Archive it instead — archiving
        keeps every record intact and can be undone.
      </p>
    </div>
  );
}
