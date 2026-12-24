'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Loader2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getStorePurgePreviewAction, permanentlyDeleteStoreAction } from '@/features/admin/server/actions';
import { matchesPermanentDeleteConfirmation, type StorePurgePreview } from '@/features/admin/domain/store-lifecycle';
import type { ManagedStoreRowView } from '@/features/admin/ui/components/store-row-actions';

const COUNT_LABELS: Array<{ key: keyof StorePurgePreview['counts']; label: string }> = [
  { key: 'orders', label: 'orders (with lines, payments and history)' },
  { key: 'purchases', label: 'purchases (with receipts and lines)' },
  { key: 'transfers', label: 'stock transfers' },
  { key: 'adjustments', label: 'stock adjustments' },
  { key: 'expenses', label: 'expenses' },
  { key: 'paymentBatches', label: 'payment batches' },
  { key: 'accountingBatches', label: 'accounting batches' },
  { key: 'stockBalances', label: 'inventory balances' },
  { key: 'stockMovements', label: 'inventory ledger entries' },
  { key: 'racks', label: 'racks' },
  { key: 'notifications', label: 'notifications' },
  { key: 'courierRecords', label: 'courier accounts and payments' },
  { key: 'communicationAccounts', label: 'communication accounts' },
  { key: 'userAssignments', label: 'user store assignments' },
  { key: 'activityEntries', label: 'activity log entries' },
];

/**
 * Permanent deletion dialog — the strongest confirmation in the app.
 *
 * Shows the store identity, a live preview of every record the purge would
 * remove, and the cross-store dependencies that block it. The confirm button
 * stays disabled until the store's exact name or code is typed, and the
 * server re-validates the same text — the dialog is ceremony, the server is
 * the authority.
 */
export function StorePermanentDeleteDialog({
  store,
  open,
  onOpenChange,
}: {
  store: ManagedStoreRowView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [preview, setPreview] = React.useState<StorePurgePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = React.useState(false);
  const [confirmText, setConfirmText] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  React.useEffect(() => {
    if (!open) {
      setConfirmText('');
      setPreview(null);
      return;
    }
    setLoadingPreview(true);
    void getStorePurgePreviewAction({ storeId: store.id }).then((result) => {
      if (result.ok) setPreview(result.data);
      else toast.error(result.error);
      setLoadingPreview(false);
    });
  }, [open, store.id]);

  const confirmed = matchesPermanentDeleteConfirmation(confirmText, store);
  const blocked = (preview?.blockers.length ?? 0) > 0;
  const purgeable = preview?.canPurge ?? false;
  const removedRows = preview ? COUNT_LABELS.filter((entry) => preview.counts[entry.key] > 0) : [];

  const submit = () => {
    startTransition(async () => {
      const result = await permanentlyDeleteStoreAction({ storeId: store.id, confirmText });
      if (result.ok) {
        toast.success(`“${store.name}” and all of its data were permanently deleted.`);
        onOpenChange(false);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle className="size-5 text-destructive" /> Permanently delete {store.name}?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-1 text-sm">
              <p>
                This removes the store <span className="font-semibold text-foreground">{store.name}</span>{' '}
                (<span className="font-mono">{store.code}</span>) and every record it owns, in one irreversible
                transaction. There is no undo and no backup inside the application.
              </p>
              <p className="text-xs text-muted-foreground">
                Business-wide records — products, stock items, customers, suppliers, users, roles and storefronts — are
                not touched.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {loadingPreview ? (
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Checking what this deletion would remove…
          </div>
        ) : preview ? (
          <div className="space-y-3">
            <div className="rounded-md border bg-muted/40 p-3 text-sm">
              <p className="mb-1.5 font-medium">This will permanently remove</p>
              {removedRows.length > 0 ? (
                <ul className="grid gap-x-6 gap-y-0.5 text-muted-foreground sm:grid-cols-2">
                  {removedRows.map((entry) => (
                    <li key={entry.key} className="tabular-nums">
                      <span className="font-semibold text-foreground">{preview.counts[entry.key]}</span> {entry.label}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No operational records — only the store itself.</p>
              )}
            </div>
            {blocked ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
                <p className="mb-1 font-medium text-destructive">Deletion is blocked</p>
                <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
                  {preview.blockers.map((blocker) => (
                    <li key={blocker.kind}>{blocker.message}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="store-purge-confirm">
            Type <span className="font-mono font-semibold">{store.code}</span> or{' '}
            <span className="font-semibold">{store.name}</span> to confirm
          </Label>
          <Input
            id="store-purge-confirm"
            value={confirmText}
            onChange={(event) => setConfirmText(event.target.value)}
            placeholder={store.code}
            autoComplete="off"
            disabled={!purgeable}
          />
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={submit} disabled={!confirmed || !purgeable || pending} loading={pending}>
            Delete forever
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
