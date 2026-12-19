'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Archive, ArchiveRestore } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { archiveProductAction, restoreProductAction } from '@/features/catalogue/server/actions';

export function ProductStatusActions({
  productId,
  productTitle,
  status,
  canArchive,
  canRestore,
}: {
  productId: string;
  productTitle: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  canArchive: boolean;
  canRestore: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  if (status === 'ARCHIVED') {
    if (!canRestore) return null;
    return (
      <Button
        variant="outline"
        size="sm"
        loading={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await restoreProductAction({ productId });
            if (result.ok) {
              toast.success('Product restored.');
              router.refresh();
            } else toast.error(result.error);
          })
        }
      >
        <ArchiveRestore className="size-4" /> Restore
      </Button>
    );
  }
  if (!canArchive) return null;

  return (
    <>
      <Button variant="warning" size="sm" onClick={() => setOpen(true)}>
        <Archive className="size-4" /> Archive
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Archive “${productTitle}”?`}
        description="The product and its stock items stop appearing in pickers. History, orders and stock movements are kept intact."
        effects={<p>Archiving never deletes inventory records or financial history.</p>}
        confirmLabel="Archive product"
        requireReason
        reasonLabel="Reason for archiving"
        loading={pending}
        onConfirm={(reason) =>
          startTransition(async () => {
            const result = await archiveProductAction({ productId, reason });
            if (result.ok) {
              toast.success('Product archived.');
              setOpen(false);
              router.refresh();
            } else toast.error(result.error);
          })
        }
      />
    </>
  );
}
