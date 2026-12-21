import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';

export type InvoiceTotalsRow = {
  key: string;
  label: string;
  value: string;
  emphasis?: boolean;
  negative?: boolean;
};

type TotalsVisibility = {
  totalsShowSubtotal: boolean;
  totalsShowLineDiscounts: boolean;
  totalsShowOrderDiscount: boolean;
  totalsShowDelivery: boolean;
  totalsShowTotalPayable: boolean;
  totalsShowTotalPaid: boolean;
  totalsShowCollected: boolean;
  totalsShowCod: boolean;
  totalsShowOutstanding: boolean;
  totalsShowChange: boolean;
  totalsShowRefunded: boolean;
};

type TotalsLabels = {
  subtotal: string;
  lineDiscounts: string;
  orderDiscount: string;
  delivery: string;
  totalPayable: string;
  totalPaid: string;
  collected: string;
  cod: string;
  outstanding: string;
  change: string;
  refunded: string;
};

/**
 * The money lines both invoices print.
 *
 * Visibility is per line and independent from the surrounding section. A line
 * is only listed when the saved order actually carries a value for it (a zero
 * delivery charge stays off the receipt), which is exactly how the documents
 * behaved before they became customizable — hiding a line never changes an
 * amount, it only removes the row from the paper.
 */
export function invoiceTotalsRows(
  invoice: OrderInvoiceViewModel,
  visibility: TotalsVisibility,
  labels: TotalsLabels,
): InvoiceTotalsRow[] {
  const rows: InvoiceTotalsRow[] = [];
  const positive = (value: string) => Number(value) > 0;
  const push = (row: InvoiceTotalsRow) => rows.push(row);

  if (visibility.totalsShowSubtotal) {
    push({ key: 'subtotal', label: labels.subtotal, value: invoice.grossAmount });
  }
  if (visibility.totalsShowLineDiscounts && positive(invoice.lineDiscountTotal)) {
    push({ key: 'lineDiscounts', label: labels.lineDiscounts, value: invoice.lineDiscountTotal, negative: true });
  }
  if (visibility.totalsShowOrderDiscount && positive(invoice.orderDiscountAmount)) {
    const label = invoice.orderDiscountType === 'PERCENT' && invoice.orderDiscountValue
      ? `${labels.orderDiscount} (${invoice.orderDiscountValue}%)`
      : labels.orderDiscount;
    push({ key: 'orderDiscount', label, value: invoice.orderDiscountAmount, negative: true });
  }
  if (visibility.totalsShowDelivery && positive(invoice.deliveryCharge)) {
    push({ key: 'delivery', label: labels.delivery, value: invoice.deliveryCharge });
  }
  if (visibility.totalsShowTotalPayable) {
    push({ key: 'totalPayable', label: labels.totalPayable, value: invoice.customerCollectable, emphasis: true });
  }
  if (visibility.totalsShowTotalPaid) {
    push({ key: 'totalPaid', label: labels.totalPaid, value: invoice.amountPaid });
  }
  if (invoice.isInStore && visibility.totalsShowCollected) {
    push({ key: 'collected', label: labels.collected, value: invoice.collectedAmount, emphasis: true });
  }
  if (!invoice.isInStore && visibility.totalsShowCod) {
    push({ key: 'cod', label: labels.cod, value: invoice.courierCollectableAmount, emphasis: true });
  }
  if (visibility.totalsShowOutstanding && positive(invoice.outstandingAmount)) {
    push({ key: 'outstanding', label: labels.outstanding, value: invoice.outstandingAmount });
  }
  if (visibility.totalsShowChange && positive(invoice.changeAmount)) {
    push({ key: 'change', label: labels.change, value: invoice.changeAmount });
  }
  if (visibility.totalsShowRefunded && positive(invoice.refundedAmount)) {
    push({ key: 'refunded', label: labels.refunded, value: invoice.refundedAmount });
  }
  return rows;
}
