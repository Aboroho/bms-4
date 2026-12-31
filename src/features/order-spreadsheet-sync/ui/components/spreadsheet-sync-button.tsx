'use client';

import * as React from 'react';
import { Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  getSpreadsheetSyncStatusAction,
  listManageableSpreadsheetStoresAction,
} from '@/features/order-spreadsheet-sync/server/actions';
import dynamic from 'next/dynamic';

// The dialog is loaded on demand so its code stays out of the Orders
// overview bundle for every user.
const SpreadsheetSyncDialog = dynamic(
  () => import('./spreadsheet-sync-dialog').then((module) => module.SpreadsheetSyncDialog),
  { ssr: false },
);

type SyncBadge = { needsAttention: number; enabledDestinations: number } | null;

/**
 * Orders-page entry point for spreadsheet synchronization. The status badge
 * is best-effort context only \u2014 every dialog action re-authorizes
 * server-side, so an inaccurate badge can never grant anything.
 */
export function SpreadsheetSyncButton({ initialStoreId }: { initialStoreId: string | null }) {
  const [open, setOpen] = React.useState(false);
  const [badge, setBadge] = React.useState<SyncBadge>(null);

  const refreshBadge = React.useCallback(async () => {
    try {
      let storeId = initialStoreId;
      if (!storeId) {
        const stores = await listManageableSpreadsheetStoresAction();
        if (!stores.ok || stores.data.length !== 1) {
          setBadge(null);
          return;
        }
        storeId = stores.data[0]!.id;
      }
      const status = await getSpreadsheetSyncStatusAction({ storeId });
      if (!status.ok) {
        setBadge(null);
        return;
      }
      setBadge({
        needsAttention: status.data.destinationsNeedingAttention,
        enabledDestinations: status.data.enabledDestinations,
      });
    } catch {
      setBadge(null);
    }
  }, [initialStoreId]);

  React.useEffect(() => {
    void refreshBadge();
  }, [refreshBadge]);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-9 gap-1.5 px-3"
        onClick={() => setOpen(true)}
        title="Manage order spreadsheet sync"
        aria-label="Manage order spreadsheet sync"
      >
        <Table2 className="size-4" aria-hidden />
        <span className="hidden sm:inline">Spreadsheet</span>
        {badge && badge.needsAttention > 0 ? (
          <Badge
            variant="outline"
            className="h-5 gap-1 border-warning bg-warning/15 px-1.5 text-[10px] text-warning-foreground"
            title={`${badge.needsAttention} destination order(s) need attention`}
          >
            {badge.needsAttention} attention
          </Badge>
        ) : badge && badge.enabledDestinations > 0 ? (
          <span
            className="size-2 rounded-full bg-emerald-500"
            title="Spreadsheet sync is on"
            aria-label="Spreadsheet sync is on"
          />
        ) : null}
      </Button>
      <SpreadsheetSyncDialog
        open={open}
        onOpenChange={setOpen}
        initialStoreId={initialStoreId}
        onClosed={() => void refreshBadge()}
      />
      <span className={cn('sr-only')} aria-live="polite">
        {badge?.needsAttention ? `${badge.needsAttention} spreadsheet destinations need attention` : ''}
      </span>
    </>
  );
}
