import { loadCourierInvoicePrintBatchAction } from '@/features/pos/server/actions';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

export type CourierLabelLoadFailure = { id: string; reason: string };

/** Data batches loaded at once. Results are stored by id, so order holds. */
export const LABEL_LOAD_BATCH_SIZE = 25;
export const LABEL_LOAD_CONCURRENCY = 3;

/** Runs `task` for indexes `0..count-1` with at most `limit` in flight. */
export async function runBoundedPool(
  count: number,
  limit: number,
  task: (index: number) => Promise<void>,
): Promise<void> {
  if (count === 0) return;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, count) }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= count) return;
        await task(index);
      }
    }),
  );
}

export type LoadCourierLabelRowsOptions = {
  /**
   * The one store this job prints for. The server re-validates the scope per
   * batch, so an id from any other store comes back as a failure, never a row.
   */
  storeId: string;
  /** Aborts bookkeeping after a superseding request or dialog reset. */
  isCancelled: () => boolean;
  /** `(loadedBatches, totalBatches)` after each successful batch. */
  onBatches?: (loaded: number, total: number) => void;
  /** `(distinct rows loaded so far)` after each successful batch. */
  onProgress?: (loadedRows: number) => void;
};

/**
 * Loads `ids` in bounded-concurrency batches. A failed batch is isolated order
 * by order so the *specific* documents that failed can be named, and the pass
 * never drops an id: whatever is missing comes back as a failure. The caller
 * owns ordering — rows are keyed by id, so printing order always follows the
 * caller's id order regardless of batch completion order.
 */
export async function loadCourierLabelRows(
  ids: string[],
  options: LoadCourierLabelRowsOptions,
): Promise<{ rows: Map<string, CourierInvoicePrintRow>; failures: CourierLabelLoadFailure[] }> {
  const rows = new Map<string, CourierInvoicePrintRow>();
  const failures: CourierLabelLoadFailure[] = [];
  const position = new Map(ids.map((id, index) => [id, index]));
  const batches: string[][] = [];
  for (let offset = 0; offset < ids.length; offset += LABEL_LOAD_BATCH_SIZE) {
    batches.push(ids.slice(offset, offset + LABEL_LOAD_BATCH_SIZE));
  }
  options.onBatches?.(0, batches.length);
  const failedBatches: { batch: string[]; reason: string }[] = [];
  let loadedBatches = 0;

  // Bounded concurrency: independent batches load in parallel and are
  // stored by id, so the printed order always follows the selection.
  await runBoundedPool(batches.length, LABEL_LOAD_CONCURRENCY, async (index) => {
    if (options.isCancelled()) return;
    const batch = batches[index]!;
    try {
      const response = await loadCourierInvoicePrintBatchAction({ orderIds: batch, storeId: options.storeId });
      if (options.isCancelled()) return;
      if (!response.ok) {
        failedBatches.push({ batch, reason: response.error || 'One or more selected orders could not be loaded.' });
        return;
      }
      for (const row of response.data) rows.set(row.id, row);
      loadedBatches += 1;
      options.onBatches?.(loadedBatches, batches.length);
      options.onProgress?.(rows.size);
    } catch {
      if (options.isCancelled()) return;
      failedBatches.push({ batch, reason: 'Could not load the selected courier labels. Please try again.' });
    }
  });
  if (options.isCancelled()) return { rows, failures };

  if (failedBatches.length > 0) {
    if (failedBatches.length === batches.length && batches.length > 1) {
      // Every batch failed: per-order retries would only add traffic to an
      // already failing service. Report once for the whole selection.
      const reason = failedBatches[0]!.reason;
      for (const id of ids) if (!rows.has(id)) failures.push({ id, reason });
    } else {
      // Isolate: ask for the failed orders one by one so the affected
      // documents are identified instead of failing the whole job blindly.
      const pending = failedBatches
        .flatMap((entry) => entry.batch)
        .filter((id) => !rows.has(id))
        .sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
      await runBoundedPool(pending.length, LABEL_LOAD_CONCURRENCY, async (index) => {
        const id = pending[index]!;
        if (options.isCancelled()) return;
        try {
          const response = await loadCourierInvoicePrintBatchAction({ orderIds: [id], storeId: options.storeId });
          if (options.isCancelled()) return;
          const row = response.ok ? response.data[0] : undefined;
          if (row) rows.set(id, row);
          else failures.push({ id, reason: (!response.ok && response.error) || 'This order could not be loaded.' });
        } catch {
          failures.push({ id, reason: 'This order could not be loaded.' });
        }
      });
    }
  }

  // Defensive completeness check: a selection is never silently truncated.
  for (const id of ids) {
    if (!rows.has(id) && !failures.some((failure) => failure.id === id)) {
      failures.push({ id, reason: 'The server did not return this order.' });
    }
  }
  failures.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
  return { rows, failures };
}
