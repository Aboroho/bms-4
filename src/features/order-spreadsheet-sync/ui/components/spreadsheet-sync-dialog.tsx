'use client';

import * as React from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ChevronDown,
  History,
  Info,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  FileSpreadsheet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/utils';
import {
  countHistoricalOrdersAction,
  getSpreadsheetSyncManagerDataAction,
  getSyncHistoryAction,
  listManageableSpreadsheetStoresAction,
  processSpreadsheetOutboxNowAction,
  removeSpreadsheetDestinationAction,
  retrySpreadsheetSyncAction,
  setSpreadsheetDestinationEnabledAction,
  setSpreadsheetProfileEnabledAction,
  testSpreadsheetDestinationAction,
  triggerHistoricalSyncAction,
} from '@/features/order-spreadsheet-sync/server/actions';
import type {
  SpreadsheetDestinationView,
  SpreadsheetManagerData,
  SpreadsheetSyncLogView,
} from '../../shared';
import { DestinationEditor } from './destination-editor';
import { SpreadsheetManualDialog } from './spreadsheet-manual-dialog';

type ManageableStore = { id: string; name: string; code: string };

export function SpreadsheetSyncDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialStoreId: string | null;
  onClosed?: () => void;
}) {
  const { open, onOpenChange, initialStoreId, onClosed } = props;
  const [stores, setStores] = React.useState<ManageableStore[]>([]);
  const [storeId, setStoreId] = React.useState<string | null>(initialStoreId);
  const [data, setData] = React.useState<SpreadsheetManagerData | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [editor, setEditor] = React.useState<'create' | SpreadsheetDestinationView | null>(null);
  const [busyDestinationId, setBusyDestinationId] = React.useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = React.useState<SpreadsheetDestinationView | null>(null);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [history, setHistory] = React.useState<SpreadsheetSyncLogView[] | null>(null);
  const [syncNowBusy, setSyncNowBusy] = React.useState(false);

  // Historical sync form state.
  const [historicalDestinationId, setHistoricalDestinationId] = React.useState<string>('ALL');
  const [fromDate, setFromDate] = React.useState('');
  const [toDate, setToDate] = React.useState('');
  const [historicalCount, setHistoricalCount] = React.useState<number | null>(null);
  const [historicalBusy, setHistoricalBusy] = React.useState(false);
  const [historicalConfirmOpen, setHistoricalConfirmOpen] = React.useState(false);
  /*
   * "Sync existing" on a destination card selects that destination in the
   * historical-sync section below and brings it into view — it NEVER starts
   * the sync itself (the count-before-confirmation flow is preserved). The
   * highlight makes the hand-off obvious and fades on the next interaction.
   */
  const [highlightedDestinationId, setHighlightedDestinationId] = React.useState<string | null>(null);
  const historicalSectionRef = React.useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadStores = React.useCallback(async () => {
    const response = await listManageableSpreadsheetStoresAction();
    if (!response.ok) {
      setLoadError(response.error);
      setStores([]);
      return;
    }
    setStores(response.data);
    setStoreId((current) => {
      if (current && response.data.some((store) => store.id === current)) return current;
      return response.data[0]?.id ?? null;
    });
  }, []);

  const reload = React.useCallback(async () => {
    if (!storeId) {
      setData(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const response = await getSpreadsheetSyncManagerDataAction({ storeId });
      if (!response.ok) throw new Error(response.error);
      setData(response.data);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Spreadsheet settings could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  React.useEffect(() => {
    if (!open) return;
    setEditor(null);
    setHistory(null);
    setHistoryOpen(false);
    setHistoricalCount(null);
    void loadStores();
    if (initialStoreId) setStoreId(initialStoreId);
  }, [open, initialStoreId, loadStores]);

  React.useEffect(() => {
    if (open && storeId) void reload();
  }, [open, storeId, reload]);

  React.useEffect(() => () => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
  }, []);

  const handleOpenChange = (next: boolean) => {
    onOpenChange(next);
    if (!next) onClosed?.();
  };

  const loadHistory = async () => {
    if (!storeId) return;
    const response = await getSyncHistoryAction({ storeId, limit: 25 });
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    setHistory(response.data);
  };

  const processQueueNow = async () => {
    if (!storeId) return;
    setSyncNowBusy(true);
    try {
      const response = await processSpreadsheetOutboxNowAction({ storeId });
      if (!response.ok) throw new Error(response.error);
      const result = response.data;
      const parts = [
        `${result.completed} order${result.completed === 1 ? '' : 's'} synced`,
        result.failed > 0 ? `${result.failed} failed` : null,
        result.parked > 0 ? `${result.parked} parked` : null,
        result.deferred > 0 ? `${result.deferred} deferred` : null,
      ].filter(Boolean);
      if (parts.length === 0 && result.claimed === 0) toast.info('Nothing is queued for this store right now.');
      else toast.success(`Manual sync: ${parts.join(', ')}. ${result.backlog} order${result.backlog === 1 ? '' : 's'} still queued.`);
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Manual sync could not run.');
    } finally {
      setSyncNowBusy(false);
    }
  };

  const toggleDestination = async (destination: SpreadsheetDestinationView, enabled: boolean) => {
    if (!storeId) return;
    setBusyDestinationId(destination.id);
    try {
      const response = await setSpreadsheetDestinationEnabledAction({
        storeId,
        destinationId: destination.id,
        isEnabled: enabled,
      });
      if (!response.ok) throw new Error(response.error);
      toast.success(enabled ? 'Destination enabled.' : 'Destination disabled — queued orders will wait.');
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The destination could not be updated.');
    } finally {
      setBusyDestinationId(null);
    }
  };

  const toggleProfile = async (enabled: boolean) => {
    if (!storeId) return;
    try {
      const response = await setSpreadsheetProfileEnabledAction({ storeId, enabled });
      if (!response.ok) throw new Error(response.error);
      toast.success(enabled ? 'Spreadsheet sync enabled for this store.' : 'Spreadsheet sync paused for this store.');
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The setting could not be updated.');
    }
  };

  const testDestination = async (destination: SpreadsheetDestinationView) => {
    if (!storeId) return;
    setBusyDestinationId(destination.id);
    try {
      const response = await testSpreadsheetDestinationAction({ storeId, destinationId: destination.id });
      if (!response.ok) throw new Error(response.error);
      if (response.data.ok) toast.success(response.data.message);
      else toast.error(response.data.message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The test failed.');
    } finally {
      setBusyDestinationId(null);
    }
  };

  const retryDestination = async (destination: SpreadsheetDestinationView) => {
    if (!storeId) return;
    setBusyDestinationId(destination.id);
    try {
      const response = await retrySpreadsheetSyncAction({ storeId, destinationId: destination.id });
      if (!response.ok) throw new Error(response.error);
      if (response.data.deferred > 0) {
        toast.success(
          `${response.data.deferred} order${response.data.deferred === 1 ? '' : 's'} currently syncing — retry queued right after the current attempt.`,
        );
      } else {
        toast.success(`${response.data.requeued} order${response.data.requeued === 1 ? '' : 's'} queued for retry.`);
      }
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Retry could not be queued.');
    } finally {
      setBusyDestinationId(null);
    }
  };

  const removeDestination = async () => {
    if (!storeId || !removeTarget) return;
    const target = removeTarget;
    setRemoveTarget(null);
    setBusyDestinationId(target.id);
    try {
      const response = await removeSpreadsheetDestinationAction({ storeId, destinationId: target.id });
      if (!response.ok) throw new Error(response.error);
      toast.success('Destination removed. Rows already in the spreadsheet were left untouched.');
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The destination could not be removed.');
    } finally {
      setBusyDestinationId(null);
    }
  };

  const historicalInput = () => ({
    storeId: storeId ?? '',
    destinationId: historicalDestinationId === 'ALL' ? null : historicalDestinationId,
    from: fromDate || null,
    to: toDate || null,
  });

  const countHistorical = async () => {
    if (!storeId) return;
    setHistoricalBusy(true);
    setHistoricalCount(null);
    try {
      const response = await countHistoricalOrdersAction(historicalInput());
      if (!response.ok) throw new Error(response.error);
      setHistoricalCount(response.data.count);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The order count could not be loaded.');
    } finally {
      setHistoricalBusy(false);
    }
  };

  const runHistorical = async () => {
    if (!storeId) return;
    setHistoricalConfirmOpen(false);
    setHistoricalBusy(true);
    try {
      const response = await triggerHistoricalSyncAction(historicalInput());
      if (!response.ok) throw new Error(response.error);
      const { matched, enqueued, capped } = response.data;
      toast.success(
        `Queued ${enqueued} of ${matched} existing orders.${capped ? ' The batch is capped — run it again for the remainder.' : ''}`,
      );
      setHistoricalCount(null);
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Existing orders could not be queued.');
    } finally {
      setHistoricalBusy(false);
    }
  };

  const selectedStore = stores.find((store) => store.id === storeId);

  const focusHistoricalDestination = (destinationId: string) => {
    setHistoricalDestinationId(destinationId);
    setHistoricalCount(null);
    setHighlightedDestinationId(destinationId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedDestinationId(null), 6000);
    historicalSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <ResponsiveDialog
        open={open}
        onOpenChange={handleOpenChange}
        title="Order spreadsheet sync"
        description="Mirror this store’s orders into Google Sheets worksheets you choose. Only the columns you map are ever written."
        /*
         * Nearly full screen (97vw × 96dvh, centered with a small margin):
         * the destination editor, mapping table and sync history need the
         * room. The sizing lands on THIS dialog only — `desktopClassName` is
         * applied last to the desktop panel (overriding the generic
         * max-w-lg/max-h defaults), `mobileSheetClassName` +
         * `mobileFullHeightRatio` only to this instance's mobile sheet
         * (96dvh "full" instead of 100dvh, ~97vw wide, centered). Every
         * other dialog keeps its default size.
         */
        desktopClassName="h-[96dvh] max-h-[96dvh] w-[97vw] max-w-[97vw] sm:max-w-[97vw]"
        mobileSheetClassName="mx-auto max-w-[97vw] border-x"
        mobileFullHeightRatio={0.96}
        mobileDefaultHeight={0.8}
        mobileDefaultMode="full"
        footer={
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
            Close
          </Button>
        }
      >
        <div className="space-y-5">
          {stores.length > 1 ? (
            <div className="space-y-1.5">
              <Label htmlFor="sheet-store">Store</Label>
              <Select
                value={storeId ?? undefined}
                onValueChange={(value) => {
                  setStoreId(value);
                  setEditor(null);
                  setHistoricalCount(null);
                  setHistory(null);
                }}
              >
                <SelectTrigger id="sheet-store" className="w-full sm:max-w-xs">
                  <SelectValue placeholder="Choose a store" />
                </SelectTrigger>
                <SelectContent>
                  {stores.map((store) => (
                    <SelectItem key={store.id} value={store.id}>
                      {store.name} ({store.code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : selectedStore ? (
            <p className="text-sm text-muted-foreground">
              Store: <span className="font-medium text-foreground">{selectedStore.name}</span>
            </p>
          ) : null}

          {loading && !data ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading spreadsheet settings…
            </p>
          ) : loadError ? (
            <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {loadError}
            </div>
          ) : stores.length === 0 ? (
            <p className="rounded-md bg-muted/60 px-3 py-2 text-sm">
              You don’t have spreadsheet management permission for any store. Ask an administrator to grant{' '}
              <strong>Manage order spreadsheet sync</strong> for your store role.
            </p>
          ) : data ? (
            editor ? (
              <DestinationEditor
                storeId={data.store.id}
                connections={data.connections}
                recentOrders={data.recentOrders}
                initial={editor === 'create' ? null : editor}
                onSaved={() => {
                  setEditor(null);
                  void reload();
                }}
                onCancel={() => setEditor(null)}
              />
            ) : (
              <>
                {data.triggersInstalled === false ? (
                  <p className="flex gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>
                      The spreadsheet-sync database triggers are MISSING on this deployment — order changes never
                      reach the queue and nothing can be written to Google Sheets. An administrator must apply the
                      pending migrations (<code className="rounded bg-background/60 px-1">npx prisma migrate deploy</code>
                      ) and verify with <code className="rounded bg-background/60 px-1">npm run diagnose:order-spreadsheet-sync</code>.
                    </span>
                  </p>
                ) : null}
                {data.workerEndpointConfigured ? null : (
                  <p className="flex gap-2 rounded-md bg-warning/15 px-3 py-2 text-sm text-warning-foreground" role="alert">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>
                      The sync endpoint is not configured on this deployment. Orders queue safely in BMS, but nothing
                      reaches Google Sheets until an administrator sets{' '}
                      <code className="rounded bg-background/60 px-1">ORDER_SPREADSHEET_SYNC_CRON_SECRET</code>.
                    </span>
                  </p>
                )}
                <p className="flex gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground" role="note">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    Background sync runs only when a scheduler calls the sync endpoint. BMS cannot verify from here
                    whether a scheduler is active — use “Sync queued orders now” to test the full pipeline without
                    waiting for it, then confirm via the pending count and sync history.
                  </span>
                </p>

                <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">Sync orders to spreadsheets</p>
                    <p className="text-xs text-muted-foreground">
                      {data.pendingOrders > 0
                        ? `${data.pendingOrders} order${data.pendingOrders === 1 ? '' : 's'} waiting to sync. `
                        : ''}
                      New and changed orders sync automatically when this is on.
                    </p>
                  </div>
                  <Switch
                    checked={data.profileEnabled}
                    onCheckedChange={(checked) => void toggleProfile(checked)}
                    aria-label="Enable spreadsheet sync for this store"
                  />
                </div>

                {/*
                  Operational status + a bounded, permission-checked manual
                  drain of the store's own queue. The external scheduler
                  stays responsible for automatic recurring sync — this only
                  makes the pipeline verifiable on demand (same lease and
                  concurrency machinery as the cron endpoint).
                */}
                <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">Sync queue</p>
                    <p className="text-xs text-muted-foreground">
                      {data.pendingOrders > 0
                        ? `${data.pendingOrders} order${data.pendingOrders === 1 ? '' : 's'} waiting to sync`
                        : 'No orders waiting to sync'}
                      {data.parkedOrders > 0
                        ? ` · ${data.parkedOrders} parked needing attention (fix the destination, then use “Retry failed”)`
                        : ''}
                      .
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={syncNowBusy}
                    onClick={() => void processQueueNow()}
                  >
                    {syncNowBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                    Sync queued orders now
                  </Button>
                </div>

                <section aria-label="Spreadsheet destinations" className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">Destinations</h3>
                    <div className="flex items-center gap-1.5">
                      <SpreadsheetManualDialog />
                      <Button type="button" size="sm" variant="outline" onClick={() => setEditor('create')}>
                        <Plus className="size-4" /> Add destination
                      </Button>
                    </div>
                  </div>
                  {data.destinations.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                      No worksheets configured yet. Add a destination, pick a workbook and worksheet under your
                      Sheets connection, then map the columns you want filled — or switch to one-row-per-item and
                      other row layouts. The <strong>Guide</strong> walks you through it.
                    </p>
                  ) : (
                    data.destinations.map((destination, index, all) => {
                      const isFirstOfWorkbook =
                        index === 0 || all[index - 1]!.spreadsheetId !== destination.spreadsheetId;
                      const workbookTabCount = all.filter((d) => d.spreadsheetId === destination.spreadsheetId).length;
                      return (
                      <React.Fragment key={destination.id}>
                      {isFirstOfWorkbook ? (
                        <p
                          className="flex items-center gap-1.5 pt-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                          data-testid={`workbook-group-${destination.spreadsheetId}`}
                        >
                          <FileSpreadsheet className="size-3.5" aria-hidden />
                          {destination.spreadsheetTitle ?? 'Workbook'}
                          {workbookTabCount > 1 ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium normal-case">
                              {workbookTabCount} tabs configured
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                      <div className="rounded-lg border p-3">
                        <div className="flex flex-wrap items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">
                              {destination.worksheetTitle}
                              <span className="font-normal text-muted-foreground">
                                {' '}
                                · {destination.spreadsheetTitle ?? 'Workbook'}
                              </span>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {destination.syncedOrders} synced
                              {destination.failedOrders > 0 ? ` · ${destination.failedOrders} need attention` : ''}
                              {destination.lastSyncedAt
                                ? ` · last synced ${formatDateTime(destination.lastSyncedAt)}`
                                : ''}
                              {!destination.isEnabled ? ' · paused' : ''}
                            </p>
                            {destination.lastError ? (
                              <p className="mt-1 truncate text-xs text-destructive" title={destination.lastError}>
                                {destination.lastError}
                              </p>
                            ) : null}
                          </div>
                          <Switch
                            checked={destination.isEnabled}
                            disabled={busyDestinationId === destination.id}
                            onCheckedChange={(checked) => void toggleDestination(destination, checked)}
                            aria-label={`Enable ${destination.worksheetTitle}`}
                          />
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            disabled={busyDestinationId === destination.id}
                            onClick={() => setEditor(destination)}
                          >
                            <Pencil className="size-3.5" /> Edit mapping
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            disabled={busyDestinationId === destination.id}
                            onClick={() => void testDestination(destination)}
                          >
                            {busyDestinationId === destination.id ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Play className="size-3.5" />
                            )}
                            Test
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            onClick={() => focusHistoricalDestination(destination.id)}
                            aria-label={`Select ${destination.worksheetTitle} for syncing existing orders`}
                          >
                            <Send className="size-3.5" /> Sync existing
                          </Button>
                          {destination.failedOrders > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8"
                              disabled={busyDestinationId === destination.id}
                              onClick={() => void retryDestination(destination)}
                            >
                              <RotateCcw className="size-3.5" /> Retry failed
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 text-destructive hover:text-destructive"
                            disabled={busyDestinationId === destination.id}
                            onClick={() => setRemoveTarget(destination)}
                          >
                            <Trash2 className="size-3.5" /> Remove
                          </Button>
                        </div>
                      </div>
                      </React.Fragment>
                      );
                    })
                  )}
                </section>

                <section
                  aria-label="Sync existing orders"
                  ref={historicalSectionRef}
                  className={cn(
                    'space-y-2 scroll-mt-3 rounded-lg border p-3 transition-shadow',
                    highlightedDestinationId && 'border-primary ring-2 ring-primary/30',
                  )}
                >
                  <h3 className="text-sm font-semibold">Sync existing orders</h3>
                  <p className="text-xs text-muted-foreground">
                    Queues orders that already exist so they appear in the chosen worksheet(s). Rows are matched by
                    order code — running this twice never creates duplicates.
                  </p>
                  {highlightedDestinationId ? (
                    <p className="text-xs font-medium text-primary" role="status">
                      Selected in the destination selector below:{' '}
                      {highlightedDestinationId === 'ALL'
                        ? 'All enabled destinations'
                        : data.destinations.find((d) => d.id === highlightedDestinationId)?.worksheetTitle}
                      . Count the orders, then confirm — nothing is queued automatically.
                    </p>
                  ) : null}
                  <div className="grid gap-2 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="historical-destination">Destination</Label>
                      <Select value={historicalDestinationId} onValueChange={(value) => { setHistoricalDestinationId(value); setHistoricalCount(null); setHighlightedDestinationId(null); }}>
                        <SelectTrigger id="historical-destination" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ALL">All enabled destinations</SelectItem>
                          {data.destinations.map((destination) => (
                            <SelectItem key={destination.id} value={destination.id}>
                              {destination.worksheetTitle}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="historical-from">Order date from</Label>
                      <Input id="historical-from" type="date" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setHistoricalCount(null); }} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="historical-to">to</Label>
                      <Input id="historical-to" type="date" value={toDate} onChange={(e) => { setToDate(e.target.value); setHistoricalCount(null); }} />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={historicalBusy} onClick={() => void countHistorical()}>
                      {historicalBusy ? <Loader2 className="size-3.5 animate-spin" /> : null} Count orders
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={historicalBusy || historicalCount === null || historicalCount === 0}
                      onClick={() => setHistoricalConfirmOpen(true)}
                    >
                      <Send className="size-3.5" /> Sync existing orders
                    </Button>
                    {historicalCount !== null ? (
                      <span className="text-sm text-muted-foreground" role="status">
                        {historicalCount} order{historicalCount === 1 ? '' : 's'} match
                      </span>
                    ) : null}
                  </div>
                </section>

                <section aria-label="Recent sync activity">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 px-1"
                    onClick={() => {
                      const next = !historyOpen;
                      setHistoryOpen(next);
                      if (next) void loadHistory();
                    }}
                  >
                    <History className="size-4" /> Recent sync activity
                    <ChevronDown className={cn('size-4 transition-transform', historyOpen && 'rotate-180')} />
                  </Button>
                  {historyOpen ? (
                    history === null ? (
                      <p className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" /> Loading…
                      </p>
                    ) : history.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No sync attempts yet.</p>
                    ) : (
                      <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                        {history.map((entry) => (
                          <li key={entry.id} className="rounded-md border px-2.5 py-1.5 text-xs">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className={cn(
                                  'h-5 px-1.5 text-[10px]',
                                  entry.outcome === 'SUCCESS' && 'border-emerald-600/40 text-emerald-700 dark:text-emerald-400',
                                  entry.outcome === 'CONFLICT' && 'border-warning text-warning-foreground',
                                  entry.outcome === 'FAILURE' && 'border-destructive/50 text-destructive',
                                )}
                              >
                                {entry.outcome === 'SUCCESS' ? 'Synced' : entry.outcome === 'CONFLICT' ? 'Conflict' : 'Failed'}
                              </Badge>
                              <span className="font-medium">{entry.orderCode ?? 'Order'}</span>
                              <span className="text-muted-foreground">
                                {entry.worksheetTitle ?? 'Worksheet'} · {entry.operation.toLowerCase()} · attempt {entry.attempts}
                              </span>
                              <span className="ml-auto text-muted-foreground">{formatDateTime(entry.createdAt)}</span>
                            </span>
                            {entry.errorMessage ? (
                              <span className="mt-0.5 block truncate text-destructive" title={entry.errorMessage}>
                                {entry.errorMessage}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )
                  ) : null}
                </section>
              </>
            )
          ) : null}
        </div>
      </ResponsiveDialog>

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(next) => {
          if (!next) setRemoveTarget(null);
        }}
        title="Remove this destination?"
        description={
          removeTarget
            ? `BMS will stop syncing to “${removeTarget.worksheetTitle}”.`
            : undefined
        }
        effects="Only the BMS configuration is removed. Rows already written to the spreadsheet stay there untouched, and other destinations are not affected."
        confirmLabel="Remove destination"
        tone="destructive"
        onConfirm={() => void removeDestination()}
      />

      <ConfirmDialog
        open={historicalConfirmOpen}
        onOpenChange={setHistoricalConfirmOpen}
        title="Sync existing orders?"
        description={
          historicalCount !== null
            ? `${historicalCount} existing order${historicalCount === 1 ? '' : 's'} will be queued for sync${
                fromDate || toDate
                  ? ` (${fromDate || '…'} to ${toDate || '…'})`
                  : ''
              }.`
            : undefined
        }
        effects="Orders are matched by order code, so already-synced rows update in place instead of duplicating. You can pause this anytime by disabling the destination."
        confirmLabel="Queue orders"
        tone="default"
        loading={historicalBusy}
        onConfirm={() => void runHistorical()}
      />
    </>
  );
}
