'use client';

import {
  createBulkOperationAction,
  getBulkOperationAction,
  processBulkOperationAction,
} from '@/features/orders/server/actions';
import type { StatusWideResult } from '@/features/orders/application/commands/order-bulk';
import type { BulkOperationSummary } from '@/features/orders/application/commands/order-bulk';

export type BulkOperationType = 'CONFIRM_ALL' | 'DISPATCH_ALL' | 'COURIER_ALL';

/**
 * The preview dialogs' selection, in exactly the server's two explicit
 * representations: an explicit id set, or all eligible minus a deselected
 * set. Absent entirely means the classic whole-scope sweep.
 */
export type BulkSelection =
  | { mode: 'explicit'; orderIds: string[] }
  | { mode: 'all'; deselectedOrderIds: string[] };

const storageKey = (type: BulkOperationType) => `bms-bulk-operation:${type}`;

/** The unfinished operation id left behind by a refresh/interruption, if any. */
export function storedBulkOperationId(type: BulkOperationType): string | null {
  try {
    return window.sessionStorage.getItem(storageKey(type));
  } catch {
    return null;
  }
}

function rememberBulkOperation(type: BulkOperationType, operationId: string | null): void {
  try {
    if (operationId) window.sessionStorage.setItem(storageKey(type), operationId);
    else window.sessionStorage.removeItem(storageKey(type));
  } catch {
    // Storage is a resume convenience only; the operation itself is durable.
  }
}

async function driveOperation(
  type: BulkOperationType,
  operationId: string,
  onProgress?: (summary: BulkOperationSummary) => void,
): Promise<StatusWideResult & { operationId: string }> {
  let response = await processBulkOperationAction({ operationId });
  if (!response.ok) throw new Error(response.error);
  onProgress?.(response.data);
  while (response.data.remainingCount > 0) {
    response = await processBulkOperationAction({ operationId });
    if (!response.ok) throw new Error(response.error);
    onProgress?.(response.data);
  }

  const result: StatusWideResult & { operationId: string } = {
    operationId,
    updated: [],
    failed: [],
    skipped: [],
    unknown: [],
  };
  for (let page = 1; ; page += 1) {
    const progress = await getBulkOperationAction({ operationId, page, pageSize: 500 });
    if (!progress.ok) throw new Error(progress.error);
    for (const candidate of progress.data.candidates) {
      const entry = { orderId: candidate.orderId, code: candidate.code };
      if (candidate.state === 'SUCCEEDED') result.updated.push(entry);
      else if (candidate.state === 'FAILED') result.failed.push({ ...entry, reason: candidate.reason ?? 'Failed.' });
      else if (candidate.state === 'SKIPPED') result.skipped.push({ ...entry, reason: candidate.reason ?? 'Skipped.' });
      else if (candidate.state === 'UNKNOWN') result.unknown.push({ ...entry, reason: candidate.reason ?? 'Outcome unknown; reconcile before retrying.' });
    }
    if (page >= progress.data.pageCount) break;
  }
  rememberBulkOperation(type, null);
  return result;
}

/**
 * Creates a durable status-wide operation (candidate snapshot + frozen
 * store scope) and drives it in bounded server-side chunks until the
 * persisted counts report completion. Progress survives a refresh: the
 * operation id is remembered in this tab and can be resumed.
 */
export async function runBulkOperation(
  type: BulkOperationType,
  onProgress?: (summary: BulkOperationSummary) => void,
  selection?: BulkSelection,
): Promise<StatusWideResult & { operationId: string }> {
  const created = await createBulkOperationAction({
    type,
    ...(selection?.mode === 'explicit' ? { orderIds: selection.orderIds } : null),
    ...(selection?.mode === 'all' ? { deselectedOrderIds: selection.deselectedOrderIds } : null),
  });
  if (!created.ok) throw new Error(created.error);
  rememberBulkOperation(type, created.data.id);
  onProgress?.(created.data);
  if (created.data.candidateCount === 0) {
    rememberBulkOperation(type, null);
    return { operationId: created.data.id, updated: [], failed: [], skipped: [], unknown: [] };
  }
  return driveOperation(type, created.data.id, onProgress);
}

export async function resumeBulkOperation(
  type: BulkOperationType,
  operationId: string,
  onProgress?: (summary: BulkOperationSummary) => void,
): Promise<StatusWideResult & { operationId: string }> {
  return driveOperation(type, operationId, onProgress);
}
