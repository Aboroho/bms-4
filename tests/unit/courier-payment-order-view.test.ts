import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync('src/app/(dashboard)/payments/[id]/page.tsx', 'utf8');
const orderPage =
  readFileSync('src/app/(dashboard)/orders/[id]/page.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-tabs.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-financial-tab.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-activity-tab.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-line-items-tab.tsx', 'utf8') +
  readFileSync('src/features/orders/ui/components/order-detail-customer-courier-tab.tsx', 'utf8');
// The payments service split into layered modules; concatenate them so the
// source-level assertions still cover the whole payments backend surface.
const service = [
  'application/commands/payment-allocation.ts',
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
const paymentDetailQuery = service.slice(service.indexOf('export async function getCourierPayment'));

describe('courier payment associated-order details', () => {
  it('shows the order code and exact consignment ID, without a tracking identifier', () => {
    expect(orderTable).toContain('Order ID / code');
    expect(orderTable).toContain('association.order.code');
    expect(orderTable).toContain('association.order.consignment?.consignmentId');
    expect(orderTable).not.toContain('trackingCode');
    expect(orderTable).not.toContain('trackingLink');
  });

  it('shows customer contact, both order status dimensions, split collections, charges, and P/L', () => {
    for (const label of [
      'Customer',
      'Payment status',
      'Order status',
      'Pre-collected',
      'Courier collected',
      'Courier delivery',
      'Courier COD',
      'Received from courier',
      'Individual P/L',
    ]) {
      expect(orderTable).toContain(label);
    }
    expect(orderTable).toContain('association.order.customerName');
    expect(orderTable).toContain('association.order.customerPhone');
    expect(orderTable).toContain('association.order.deliveryDistrict');
    expect(orderTable).toContain('association.order.settlementStatus');
    expect(orderTable).toContain('association.order.status');
    expect(orderTable).toContain("association.order.collections.filter((collection) => collection.source !== 'COURIER')");
    expect(orderTable).toContain('const reconciliationDisplay = association.reconciliationDisplay');
    expect(orderTable).toContain('reconciliationDisplay.courierCollected');
    expect(orderTable).toContain('reconciliationDisplay.deliveryCharge');
    expect(orderTable).toContain('reconciliationDisplay.codCharge');
    expect(orderTable).toContain('reconciliationDisplay.receivedFromCourier');
    expect(orderTable).toContain("'Matched order'");
    expect(orderTable).toContain('association.financials.profitLoss');
  });

  it('selects the per-consignment collection and customer/order details for the page', () => {
    // The courier's own reported components win; without them the amount the
    // association still owes is used instead of hiding the received total.
    expect(paymentDetailQuery).toContain('const courierCollected = hasCourierReportedComponents ? financials.courierCollected : money(association.amount);');
    expect(paymentDetailQuery).toContain('money(courierCollected.minus(financials.courierDeliveryCharge).minus(financials.courierCodCharge))');
    expect(paymentDetailQuery).toContain('financials.courierDeliveryCharge');
    expect(paymentDetailQuery).toContain('financials.courierCodCharge');
    expect(paymentDetailQuery).toContain('customerPhone: true');
    expect(paymentDetailQuery).toContain('deliveryDistrict: true');
    expect(paymentDetailQuery).toContain('consignment: { select: { consignmentId: true, codAmount: true } }');
    expect(paymentDetailQuery).not.toContain('trackingCode: true');
  });

  it('uses matched-order financial projections instead of hiding received amounts when courier fields are absent', () => {
    // The order financial tab reads the shared financial projection, so a
    // missing courier report can never blank out money that was received.
    expect(orderPage).toContain('formatMoney(financials.courierCollected)');
    expect(orderPage).toContain('formatMoney(financials.netReceived)');
    expect(orderPage).toContain('Collections, charges &amp; refunds');
    expect(orderPage).not.toContain('profitSnapshot');
  });

  it('persists and displays the latest unmatched consignment money and contact fields', () => {
    expect(service).toContain('data: { unmatchedRows: unmatchedRows as Prisma.InputJsonValue }');
    expect(service).toContain('totalReceived,');
    for (const label of ['Order ID (invoice)', 'Consignment ID', 'Customer', 'COD', 'Collected', 'Delivery charge', 'COD charge', 'Total received']) {
      expect(page).toContain(label);
    }
    expect(page).toContain('Resync fetches the current courier detail');
  });

  it('has no manual aggregate deduction-allocation surface or service', () => {
    expect(page).not.toContain('Deduction allocation');
    expect(service).not.toContain('allocateDeduction');
  });
});
