import 'server-only';

import type { SessionUser } from '@/lib/auth/session';
import { getPurchaseDetail } from './purchase-queries';
import { pendingOf, receivedValueOf } from '@/features/purchases/shared';
import { getAvailability } from '@/features/inventory/server';

/** One receipt line offered by the receipt-correction form. */
export type PurchaseCorrectionLine = {
  id: string;
  receiptCode: string;
  sku: string;
  title: string;
  remainingQuantity: number;
  available: number;
};

export type PurchaseDetailPageData = {
  purchase: Awaited<ReturnType<typeof getPurchaseDetail>>;
  showCosts: boolean;
  isClosed: boolean;
  canReceive: boolean;
  canEdit: boolean;
  canComplete: boolean;
  canCancel: boolean;
  canAdjustExtra: boolean;
  canCorrectReceipt: boolean;
  extraUnits: number;
  hasExtra: boolean;
  correctionLines: PurchaseCorrectionLine[];
  receivedValue: Awaited<ReturnType<typeof receivedValueOf>>;
  orderedUnits: number;
  receivedUnits: number;
  lostUnits: number;
  pendingUnits: number;
  receiptPurchaseLines: Array<{
    id: string;
    sku: string;
    title: string;
    orderedQuantity: number;
    receivedQuantity: number;
    lostQuantity: number;
    unitCost: string | null;
  }>;
};

/**
 * Read model for the purchase detail route: the purchase projection plus the
 * receipt-correction availability view. A correction may only take stock back
 * from the saleable bucket of the purchase's own store (policy §3.6), so the
 * availability read is scoped to that store and those stock items.
 */
export async function loadPurchaseDetailPage(id: string, user: SessionUser): Promise<PurchaseDetailPageData> {
  const purchase = await getPurchaseDetail(id, user);
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const isClosed = purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED';
  const canReceive = (user.isAdministrator || user.permissions.has('purchases.receive')) && !isClosed;
  const canEdit = (user.isAdministrator || user.permissions.has('purchases.edit')) && !isClosed;
  const canComplete = (user.isAdministrator || user.permissions.has('purchases.complete')) && !isClosed;
  const canCancel = (user.isAdministrator || user.permissions.has('purchases.cancel')) && !isClosed;
  /*
   * Extra received is the one correction that survives Complete (policy §3.6),
   * and only opens once every ordered unit has arrived (§3.3.2).
   */
  const canAdjustExtra =
    (user.isAdministrator || user.permissions.has('purchases.extra_received')) &&
    purchase.status !== 'CANCELLED' &&
    purchase.lines.every((line) => pendingOf(line) === 0 && line.lostQuantity === 0);
  const extraUnits = purchase.lines.reduce((total, line) => total + line.extraReceivedQuantity, 0);
  const hasExtra = extraUnits !== 0;
  const canCorrectReceipt = (user.isAdministrator || user.permissions.has('purchases.receive')) && !isClosed;

  const stockItemIds = purchase.lines.map((line) => line.stockItemId);
  const availability = canCorrectReceipt ? await getAvailability(purchase.storeId, stockItemIds) : null;
  const correctionLines: PurchaseCorrectionLine[] = purchase.receipts
    .filter((receipt) => !receipt.deletedAt)
    .flatMap((receipt) =>
      receipt.lines
        .filter((line) => !line.deletedAt && !line.isExtraReceived)
        .map((line) => ({
          id: line.id,
          receiptCode: receipt.code,
          sku: line.snapshotSku,
          title: line.snapshotTitle,
          remainingQuantity: line.quantity,
          available: availability?.get(line.stockItemId)?.available ?? 0,
        })),
    );

  const receivedValue = receivedValueOf(purchase.receipts);
  const orderedUnits = purchase.lines.reduce((total, line) => total + line.orderedQuantity, 0);
  const receivedUnits = purchase.lines.reduce((total, line) => total + line.receivedQuantity, 0);
  const lostUnits = purchase.lines.reduce((total, line) => total + line.lostQuantity, 0);
  const pendingUnits = purchase.lines.reduce((total, line) => total + pendingOf(line), 0);
  const receiptPurchaseLines = purchase.lines.map((line) => ({
    id: line.id,
    sku: line.snapshotSku,
    title: line.snapshotTitle,
    orderedQuantity: line.orderedQuantity,
    receivedQuantity: line.receivedQuantity,
    lostQuantity: line.lostQuantity,
    unitCost: showCosts ? (line.unitCost?.toString() ?? null) : null,
  }));

  return {
    purchase,
    showCosts,
    isClosed,
    canReceive,
    canEdit,
    canComplete,
    canCancel,
    canAdjustExtra,
    canCorrectReceipt,
    extraUnits,
    hasExtra,
    correctionLines,
    receivedValue,
    orderedUnits,
    receivedUnits,
    lostUnits,
    pendingUnits,
    receiptPurchaseLines,
  };
}
