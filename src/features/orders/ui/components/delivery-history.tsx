'use client';

import * as React from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PhoneDeliveryHistory } from '@/features/orders/application/queries/phone-delivery-history';

/**
 * What the panel shows while/after the delivery-history lookup runs. The
 * `done` result carries Steadfast and BMS as separate sections — they are
 * never merged into one another (see phone-delivery-history.ts).
 */
export type DeliveryHistoryView =
  | { status: 'loading' }
  | { status: 'done'; result: PhoneDeliveryHistory }
  | { status: 'failed'; message: string; retryable: boolean };

const VOLUME_BAND_LABELS: Record<string, string> = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  very_high: 'Very high',
};

/** Humanize a provider code without inventing semantics: `no_response` → "No response". */
function humanizeCode(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onRetry}>
      <RefreshCw className="size-3" aria-hidden /> Retry
    </Button>
  );
}

/**
 * The compact Steadfast+BMS delivery-history block shown under the customer
 * phone in order entry. Informational only. Nulls stay "not disclosed" —
 * never rendered as 0% or a clean record; percentages are shown exactly as
 * Steadfast rounds them (they may add up to 99%).
 */
export function DeliveryHistory({ view, onRetry }: { view: DeliveryHistoryView; onRetry: () => void }) {
  if (view.status === 'loading') {
    return (
      <p className="flex items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground" role="status">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Checking delivery history…
      </p>
    );
  }

  if (view.status === 'failed') {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs text-muted-foreground" role="status">
        <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
        <span className="min-w-0 flex-1">{view.message} You can still create the order.</span>
        {view.retryable ? <RetryButton onRetry={onRetry} /> : null}
      </div>
    );
  }

  const { steadfast, bms } = view.result;
  const showReports =
    steadfast.state === 'ok' &&
    ((steadfast.totalReports !== null && steadfast.totalReports > 0) ||
      (steadfast.fraudCategories !== null && steadfast.fraudCategories.length > 0) ||
      steadfast.doubtfulReports === true);

  return (
    <div className="space-y-2.5 rounded-lg border bg-muted/20 px-3 py-2.5" aria-label="Delivery history">
      {/* ---------- Steadfast (all merchants) ------------------------------ */}
      <div className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Steadfast delivery history</p>
        {steadfast.state === 'ok' ? (
          <>
            {steadfast.deliveryRatio !== null || steadfast.cancellationRatio !== null ? (
              <>
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm">
                  {steadfast.deliveryRatio !== null ? (
                    <span>
                      Delivered: <strong className="tabular-nums">{Math.round(steadfast.deliveryRatio)}%</strong>
                    </span>
                  ) : null}
                  {steadfast.cancellationRatio !== null ? (
                    <span>
                      Cancelled: <strong className="tabular-nums">{Math.round(steadfast.cancellationRatio)}%</strong>
                    </span>
                  ) : null}
                </div>
                <div
                  className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
                  role="img"
                  aria-label={[
                    steadfast.deliveryRatio !== null ? `Delivered ${Math.round(steadfast.deliveryRatio)} percent` : null,
                    steadfast.cancellationRatio !== null ? `cancelled ${Math.round(steadfast.cancellationRatio)} percent` : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                >
                  {steadfast.deliveryRatio !== null ? (
                    <span className="h-full bg-success" style={{ width: `${clampPercent(steadfast.deliveryRatio)}%` }} />
                  ) : null}
                  {steadfast.cancellationRatio !== null ? (
                    <span className="h-full bg-warning" style={{ width: `${clampPercent(steadfast.cancellationRatio)}%` }} />
                  ) : null}
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">No completed parcel history on Steadfast for this number yet.</p>
            )}

            {steadfast.volumeBand || steadfast.volumeRange ? (
              <p className="text-xs text-muted-foreground">
                Volume:{' '}
                <span className="font-medium text-foreground">
                  {steadfast.volumeBand ? (VOLUME_BAND_LABELS[steadfast.volumeBand.toLowerCase()] ?? humanizeCode(steadfast.volumeBand)) : null}
                </span>
                {steadfast.volumeRange ? (
                  <>
                    {' · '}
                    <span>
                      <span className="sr-only">customer history</span>
                      {steadfast.volumeRange} parcels
                    </span>
                  </>
                ) : null}
              </p>
            ) : null}

            {steadfast.deliveredCount !== null || steadfast.cancelledCount !== null ? (
              <p className="text-xs text-muted-foreground">
                Exact parcels across merchants:{' '}
                {steadfast.deliveredCount !== null ? `${steadfast.deliveredCount} delivered` : 'delivered not disclosed'}
                {' · '}
                {steadfast.cancelledCount !== null ? `${steadfast.cancelledCount} cancelled` : 'cancelled not disclosed'}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">Exact parcel counts are not disclosed for this check.</p>
            )}

            {showReports ? (
              <div className="space-y-0.5">
                <p className="text-xs text-muted-foreground">
                  Merchant reports:{' '}
                  <span className="font-medium text-foreground">{steadfast.totalReports ?? '—'}</span>
                  {steadfast.fraudCategories && steadfast.fraudCategories.length > 0
                    ? ` — ${steadfast.fraudCategories.map((category) => `${humanizeCode(category.code)}: ${category.count}`).join(' · ')}`
                    : null}
                </p>
                {steadfast.doubtfulReports === true ? (
                  <p className="text-xs font-medium text-warning-foreground dark:text-warning">Some reports against this number are doubtful.</p>
                ) : null}
                <p className="text-[11px] text-muted-foreground">Reports by merchants — not confirmed fraud findings.</p>
              </div>
            ) : null}
          </>
        ) : steadfast.state === 'rate-limited' ? (
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <span>{steadfast.message} Delivery history is unavailable right now; the order is unaffected.</span>
          </p>
        ) : steadfast.state === 'error' ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="flex min-w-0 flex-1 items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              <span>{steadfast.message}</span>
            </span>
            {steadfast.retryable ? <RetryButton onRetry={onRetry} /> : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{steadfast.message}</p>
        )}
      </div>

      {/* ---------- Our system (BMS's own orders) -------------------------- */}
      <div className="space-y-1 border-t pt-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Our system</p>
        {bms.totalOrders === 0 ? (
          <p className="text-xs text-muted-foreground">No orders recorded for this number in our system yet.</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {bms.totalOrders} order{bms.totalOrders === 1 ? '' : 's'}
              </span>{' '}
              · Delivered {bms.delivered} · Cancelled {bms.cancelled} · In progress {bms.inProgress}
              {bms.otherTerminal > 0 ? ` · Other outcomes ${bms.otherTerminal}` : ''}
            </p>
            {bms.deliveryRatioPct !== null ? (
              <p className="text-xs text-muted-foreground">
                Our delivered share: <strong className="tabular-nums text-foreground">{bms.deliveryRatioPct}%</strong> of finished orders
                (delivered + cancelled)
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">No finished deliveries in our system yet — no success rate to show.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
