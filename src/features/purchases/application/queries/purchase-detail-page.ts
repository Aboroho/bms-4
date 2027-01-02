import 'server-only';


import { getPurchaseDetail } from './purchase-queries';
import { availableToDraftOf, pendingOf, receivedValueOf } from '@/features/purchases/shared';
import { sortPurchaseLines } from '@/features/purchases/domain/purchase-sorting';
import { getAvailability } from '@/features/inventory/server';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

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
  /** Any receipt record exists (draft, confirmed or deleted) or any received quantity stands. */
  hasReceiptHistory: boolean;
  /** Active draft receipts await confirmation. */
  hasDraftReceipts: boolean;
  /** Active draft units reserved per purchase line (ordinary + extra). */
  draftReservedUnits: number;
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
    /** Units on active draft receipts for this line (ordinary + extra). */
    draftReservedQuantity: number;
    /** ordered − confirmed received − lost − draft-reserved. */
    receivableQuantity: number;
    /** Purchase-order cost snapshot; non-null costs are fixed at receiving. */
    unitCost: string | null;
  }>;
};

/**
 * Read model for the purchase detail route: the purchase projection plus the
 * receipt-correction availability view. A correction may only take stock back
 * from the saleable bucket of the purchase's own store (policy §3.6), so the
 * availability read is scoped to that store and those stock items — and only
 * CONFIRMED receipts offer corrections: drafts are edited, not corrected.
 */
export async function loadPurchaseDetailPage(id: string, user: SessionUser): Promise<PurchaseDetailPageData> {
  const purchase = await getPurchaseDetail(id, user);
  const showCosts = user.isSuperAdmin || can(user, 'costs.view');
  const isClosed = purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED';
  const canReceive = (user.isSuperAdmin || can(user, 'purchases.receive')) && !isClosed;
  const canEdit = (user.isSuperAdmin || can(user, 'purchases.edit')) && !isClosed;

  // Receipt history starts with the first receipt record — draft or confirmed,
  // active or soft-deleted — or with recorded received/extra quantities. It can
  // never be erased, and it blocks cancellation.
  const hasReceiptHistory =
    purchase.receipts.length > 0 || purchase.lines.some((line) => line.receivedQuantity > 0 || line.extraReceivedQuantity !== 0);
  const activeDraftReceipts = purchase.receipts.filter((receipt) => !receipt.deletedAt && !receipt.confirmedAt);
  const hasDraftReceipts = activeDraftReceipts.length > 0;

  const canComplete = (user.isSuperAdmin || can(user, 'purchases.complete')) && !isClosed && !hasDraftReceipts;
  // The authoritative guard lives in cancelPurchase(); the UI simply must not
  // offer an action that would always be refused.
  const canCancel = (user.isSuperAdmin || can(user, 'purchases.cancel')) && !isClosed && !hasReceiptHistory;
  /*
   * Extra received is the one correction that survives Complete (policy §3.6),
   * and only opens once every ordered unit has arrived (§3.3.2).
   */
  const canAdjustExtra =
    (user.isSuperAdmin || can(user, 'purchases.extra_received')) &&
    purchase.status !== 'CANCELLED' &&
    purchase.lines.every((line) => pendingOf(line) === 0 && line.lostQuantity === 0);
  const extraUnits = purchase.lines.reduce((total, line) => total + line.extraReceivedQuantity, 0);
  const hasExtra = extraUnits !== 0;
  const canCorrectReceipt = (user.isSuperAdmin || can(user, 'purchases.receive')) && !isClosed;

  // Active draft receipts reserve part of the remaining receivable quantity.
  const draftReserved = new Map<string, number>();
  for (const receipt of activeDraftReceipts) {
    for (const line of receipt.lines) {
      if (line.deletedAt || line.quantity <= 0) continue;
      draftReserved.set(line.purchaseLineId, (draftReserved.get(line.purchaseLineId) ?? 0) + line.quantity);
    }
  }

  const stockItemIds = purchase.lines.map((line) => line.stockItemId);
  const availability = canCorrectReceipt ? await getAvailability(purchase.storeId, stockItemIds) : null;
  const correctionLines: PurchaseCorrectionLine[] = purchase.receipts
    .filter((receipt) => !receipt.deletedAt && receipt.confirmedAt)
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
  const draftReservedUnits = [...draftReserved.values()].reduce((total, reserved) => total + reserved, 0);
  /*
   * The receipt-management flows (confirm dialog, draft-receipt item editor,
   * extra-received list) walk the purchase's lines in the shared purchase
   * order — base products by base SKU, variants by generation attribute
   * precedence — instead of the historical PurchaseLine.position. Line ids,
   * quantities and costs are carried through unchanged.
   */
  const orderedLines = sortPurchaseLines(
    purchase.lines.map((line) => ({
      line,
      id: line.id,
      baseSku: line.stockItem.product.baseSku,
      sku: line.snapshotSku,
      attributes: (line.stockItem.variant?.attributes ?? []).map((attribute) => ({
        attributeId: attribute.attributeId,
        value: attribute.attributeValue.value,
      })),
      productAttributes: line.stockItem.product.attributes.map((attribute) => ({
        attributeId: attribute.attributeId,
        imagePriority: attribute.imagePriority,
      })),
    })),
  ).map(({ line }) => line);

  const receiptPurchaseLines = orderedLines.map((line) => ({
    id: line.id,
    sku: line.snapshotSku,
    title: line.snapshotTitle,
    orderedQuantity: line.orderedQuantity,
    receivedQuantity: line.receivedQuantity,
    lostQuantity: line.lostQuantity,
    draftReservedQuantity: draftReserved.get(line.id) ?? 0,
    // The same available-to-draft formula the commands validate with.
    receivableQuantity: availableToDraftOf(line, draftReserved.get(line.id) ?? 0),
    // Only a non-null purchase-order cost is fixed; null means the receiving
    // cost is entered at receiving (cost-visible users only).
    unitCost: line.unitCost === null ? null : (showCosts ? line.unitCost.toString() : null),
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
    hasReceiptHistory,
    hasDraftReceipts,
    draftReservedUnits,
    correctionLines,
    receivedValue,
    orderedUnits,
    receivedUnits,
    lostUnits,
    pendingUnits,
    receiptPurchaseLines,
  };
}
