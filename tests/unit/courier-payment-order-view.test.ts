import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync('src/app/(dashboard)/payments/[id]/page.tsx', 'utf8');
const service = readFileSync('src/features/payments/service.ts', 'utf8');
const orderTable = page.slice(page.indexOf('function PaymentOrdersTable'), page.indexOf('function ReconciliationCard'));
const paymentDetailQuery = service.slice(service.indexOf('export async function getCourierPayment'), service.indexOf('export async function paymentProviders'));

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
    expect(orderTable).toContain('association.order.amountPaid');
    expect(orderTable).toContain('association.courierCollectedAmount');
    expect(orderTable).toContain('association.allocatedDelivery');
    expect(orderTable).toContain('association.allocatedCod');
    expect(orderTable).toContain('association.financials.profitLossAmount');
  });

  it('selects the per-consignment collection and customer/order details for the page', () => {
    expect(paymentDetailQuery).toContain('courierCollectedAmount: true');
    expect(paymentDetailQuery).toContain('receivedFromCourier: association.courierCollectedAmount');
    expect(paymentDetailQuery).toContain('.minus(association.allocatedDelivery).minus(association.allocatedCod)');
    expect(paymentDetailQuery).toContain('customerPhone: true');
    expect(paymentDetailQuery).toContain('deliveryDistrict: true');
    expect(paymentDetailQuery).toContain('consignment: { select: { consignmentId: true } }');
    expect(paymentDetailQuery).not.toContain('trackingCode: true');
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
