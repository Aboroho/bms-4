'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { BulkSelection } from '@/features/orders/ui/hooks/use-bulk-operation';

export type BulkCandidatePreviewItem = {
  orderId: string;
  code: string;
  statusLabel: string;
};

const PAGE_SIZE = 25;

/**
 * The per-order selection list inside the bulk preview dialogs (confirm-all,
 * dispatch-all, send-all-to-courier). Every server-authorized candidate
 * starts selected; unchecking removes exactly that order, and the choice is
 * kept in the dialog's state across pages — paging only changes which slice
 * is rendered, never the selection.
 *
 * The selection is reported in the server's two explicit representations:
 * "all minus deselected" while the user is only unchecking a few of the full
 * set (the payload stays proportional to the unchecks), and an explicit id
 * list once they clear everything and tick individual orders back on.
 * Submit stays disabled at zero selected — an empty selection is never sent,
 * and the server rejects it too.
 */
export function BulkCandidatePreview({
  candidates,
  disabled,
  onSelectionChange,
}: {
  candidates: BulkCandidatePreviewItem[];
  disabled?: boolean;
  onSelectionChange: (selection: BulkSelection, selectedCount: number) => void;
}) {
  const [mode, setMode] = React.useState<'all' | 'explicit'>('all');
  const [excluded, setExcluded] = React.useState<ReadonlySet<string>>(new Set());
  const [included, setIncluded] = React.useState<ReadonlySet<string>>(new Set());
  const [page, setPage] = React.useState(1);

  // A fresh candidate list (dialog reopened / scope changed) starts over with
  // everything selected, exactly like a fresh preview should.
  const candidatesKey = candidates.map((candidate) => candidate.orderId).join('|');
  React.useEffect(() => {
    setMode('all');
    setExcluded(new Set());
    setIncluded(new Set());
    setPage(1);
  }, [candidatesKey]);

  const selectedCount =
    mode === 'all'
      ? candidates.reduce((count, candidate) => count + (excluded.has(candidate.orderId) ? 0 : 1), 0)
      : candidates.reduce((count, candidate) => count + (included.has(candidate.orderId) ? 1 : 0), 0);

  React.useEffect(() => {
    onSelectionChange(
      mode === 'all'
        ? { mode: 'all', deselectedOrderIds: [...excluded] }
        : { mode: 'explicit', orderIds: candidates.filter((candidate) => included.has(candidate.orderId)).map((candidate) => candidate.orderId) },
      selectedCount,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, excluded, included, candidatesKey]);

  const pageCount = Math.max(1, Math.ceil(candidates.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const visible = candidates.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const isChecked = (orderId: string) => (mode === 'all' ? !excluded.has(orderId) : included.has(orderId));

  const toggle = (orderId: string, checked: boolean) => {
    if (mode === 'all') {
      setExcluded((current) => {
        const next = new Set(current);
        if (checked) next.delete(orderId);
        else next.add(orderId);
        return next;
      });
    } else {
      setIncluded((current) => {
        const next = new Set(current);
        if (checked) next.add(orderId);
        else next.delete(orderId);
        return next;
      });
    }
  };

  const selectAll = () => {
    setMode('all');
    setExcluded(new Set());
    setIncluded(new Set());
  };

  const clearSelection = () => {
    setMode('explicit');
    setIncluded(new Set());
  };

  if (candidates.length === 0) {
    return <p className="text-sm text-muted-foreground">No orders are eligible right now.</p>;
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-foreground" role="status">
          <span className="font-semibold tabular-nums">{selectedCount}</span> of{' '}
          <span className="tabular-nums">{candidates.length}</span> selected
        </p>
        <div className="flex items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={selectAll} disabled={disabled}>
            Select all
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={clearSelection} disabled={disabled}>
            Clear
          </Button>
        </div>
      </div>

      <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">
        {visible.map((candidate) => (
          <li key={candidate.orderId}>
            <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm hover:bg-accent/60">
              <input
                type="checkbox"
                value={candidate.orderId}
                aria-label={`Include ${candidate.code}`}
                checked={isChecked(candidate.orderId)}
                disabled={disabled}
                onChange={(event) => toggle(candidate.orderId, event.target.checked)}
                className="size-4 shrink-0 rounded border-input accent-primary"
              />
              <span className="min-w-0 flex-1 break-all font-mono text-xs font-medium">{candidate.code}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{candidate.statusLabel}</span>
            </label>
          </li>
        ))}
      </ul>

      {pageCount > 1 ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            disabled={disabled || safePage <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Previous
          </Button>
          <span className="tabular-nums">
            Page {safePage} of {pageCount}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            disabled={disabled || safePage >= pageCount}
            onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}
