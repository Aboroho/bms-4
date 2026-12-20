import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync('src/app/(dashboard)/courier-payment/[id]/page.tsx', 'utf8');
const listPage = readFileSync('src/app/(dashboard)/courier-payment/page.tsx', 'utf8');
const orderPage =
  readFileSync('src/app/(dashboard)/orders/[id]/page.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-tabs.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-financial-tab.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-activity-tab.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-line-items-tab.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-customer-courier-tab.tsx', 'utf8');
const commands = [
  'application/commands/payment-allocation.ts',
  'application/commands/payment-charges.ts',
  'application/commands/payment-sync.ts',
  'application/commands/payment-sync-normalize.ts',
  'application/commands/payment-sync-snapshot.ts',
  'application/commands/payment-sync-settlement.ts',
  'application/queries/payment-list.ts',
  'application/queries/payment-summary.ts',
  'application/queries/payment-reconciliation.ts',
]
  .map((file) => readFileSync(`src/features/payments/${file}`, 'utf8'))
  .join('\n');
const orderTable = page.slice(page.indexOf('function PaymentOrdersTable'), page.indexOf('function ReconciliationCard'));
const paymentDetailQuery = commands.slice(commands.indexOf('export async function getCourierPayment'));

describe('courier payment associated-order details', () => {
  it('lives on /courier-payment and no longer on /payments', () => {
    expect(listPage).toContain("'/courier-payment'");
    expect(page).toContain("href: '/courier-payment'");
    expect(page).not.toContain('href: \'/payments\'');
  });

  it('shows the order code and exact consignment ID, without a tracking identifier', () => {
    expect(orderTable).toContain('Order ID');
    expect(orderTable).toContain('association.order.code');
    expect(orderTable).toContain('association.order.consignment?.consignmentId');
    expect(orderTable).not.toContain('trackingCode');
    expect(orderTable).not.toContain('trackingLink');
  });

  it('shows exactly the courier reconciliation field set and no order P/L or pre-collected money', () => {
    for (const label of [
      'Customer',
      'Payment status',
      'Order status',
      'Courier collected',
      'Courier delivery charge',
      'Courier COD charge',
      'Net received',
      'RemovePaymentOrderButton',
    ]) {
      expect(orderTable).toContain(label);
    }
    expect(orderTable).not.toContain('Pre-collected');
    expect(orderTable).not.toContain('Individual P/L');
    expect(orderTable).not.toContain('profitLoss');
    expect(orderTable).not.toContain("collection.source !== 'COURIER'");
    expect(page).not.toContain('Payment P/L');

    expect(orderTable).toContain('association.order.customerName');
    expect(orderTable).toContain('association.order.customerPhone');
    expect(orderTable).toContain('association.order.deliveryDistrict');
    expect(orderTable).toContain('association.order.settlementStatus');
    expect(orderTable).toContain('association.order.status');
    expect(orderTable).toContain('display.collected');
    expect(orderTable).toContain('display.deliveryCharge');
    expect(orderTable).toContain('display.codCharge');
    expect(orderTable).toContain('display.netReceived');
  });

  it('offers the manual delivery charge only while the courier has not reported one', () => {
    expect(orderTable).toContain('AddDeliveryChargeButton');
    expect(orderTable).toContain('canMatch && display.deliveryCharge === null');
    expect(orderTable).toContain('Manual · provisional');
    expect(orderTable).toContain('Not reported');
  });

  it('reads collected and charges only from this provider payment and consignment', () => {
    expect(paymentDetailQuery).toContain('courierCollectionKey(payment.provider, payment.paymentId, consignmentId)');
    expect(paymentDetailQuery).toContain("entry.source === 'COURIER' && entry.sourceKey === key");
    expect(paymentDetailQuery).toContain('courierCodCharge(collected, deliveryCharge)');
    expect(paymentDetailQuery).toContain('courierNetReceived(collected, deliveryCharge, codCharge)');
    expect(paymentDetailQuery).not.toContain("'MATCHED_ORDER'");
    expect(paymentDetailQuery).not.toContain('hasCourierReportedComponents');
    expect(paymentDetailQuery).toContain('customerPhone: true');
    expect(paymentDetailQuery).toContain('deliveryDistrict: true');
    expect(paymentDetailQuery).toContain('consignment: { select: { consignmentId: true, codAmount: true } }');
    expect(paymentDetailQuery).not.toContain('trackingCode: true');
  });

  it('keeps the order financial tab reading the shared financial projection', () => {
    expect(orderPage).toContain('formatMoney(financials.courierCollected)');
    expect(orderPage).toContain('formatMoney(financials.netReceived)');
    expect(orderPage).toContain('Collections, charges &amp; refunds');
    expect(orderPage).not.toContain('profitSnapshot');
  });

  it('persists and displays the latest unmatched consignment money and contact fields', () => {
    expect(commands).toContain('data: { unmatchedRows: unmatchedRows as Prisma.InputJsonValue }');
    expect(commands).toContain('totalReceived: totalReceived === null ? null : totalReceived.toFixed(2),');
    for (const label of ['Order ID (invoice)', 'Consignment ID', 'Customer', 'COD', 'Collected', 'Delivery charge', 'COD charge', 'Total received']) {
      expect(page).toContain(label);
    }
    expect(page).toContain('Resync fetches the current courier detail');
  });

  it('removes a match by deactivating it and keeps the payment batch untouched', () => {
    expect(commands).toContain('suppressAutomaticMatch: true');
    expect(commands).toContain('clearCourierPaymentFinancials(tx, association.orderId');
    expect(commands).not.toContain('paymentBatchOrder.delete');
    expect(commands).not.toContain('tx.order.delete');
    expect(commands).toContain("action: 'PAYMENT_ORDER_MATCH_REMOVED'");
  });

  it('has no manual aggregate deduction-allocation surface or service', () => {
    expect(page).not.toContain('Deduction allocation');
    expect(commands).not.toContain('allocateDeduction');
  });
});
