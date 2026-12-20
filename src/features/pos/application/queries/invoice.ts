import 'server-only';

import { prisma } from '@/lib/db';
import { dec, money, sum } from '@/lib/money';
import { outstandingAfterCollections } from '@/features/financials/domain/order-financials';

export type InvoiceLineItem = {
  id: string;
  sku: string;
  name: string;
  variantLabel: string | null;
  quantity: number;
  unitPrice: string;
  discountType: string | null;
  discountValue: string | null;
  lineDiscount: string;
  lineTotal: string;
};

export type OrderInvoiceViewModel = {
  orderId: string;
  code: string;
  channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER' | 'WEBSITE';
  createdAt: string;
  orderDate: string;
  store: { name: string; address: string | null; phone: string | null; code: string };
  customer: { name: string; phone: string | null; altPhone: string | null; address: string | null; district: string | null; upazila: string | null };
  cashierName: string | null;
  items: InvoiceLineItem[];
  // Financial snapshot (from saved order) — never recomputed from catalogue prices.
  grossAmount: string;
  lineDiscountTotal: string;
  orderDiscountType: string | null;
  orderDiscountValue: string | null;
  orderDiscountAmount: string;
  deliveryCharge: string;
  customerCollectable: string;
  amountPaid: string;
  collectedAmount: string;
  refundedAmount: string;
  outstandingAmount: string;
  changeAmount: string;
  courierCollectableAmount: string;
  isInStore: boolean;
  status: string;
  paymentStatus: string;
};

function moneyStr(value: unknown): string {
  return money(dec((value as string | number | null | undefined) ?? 0)).toString();
}

export async function buildOrderInvoiceViewModel(orderId: string): Promise<OrderInvoiceViewModel | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      channel: true,
      createdAt: true,
      orderDate: true,
      status: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      createdByName: true,
      grossAmount: true,
      lineDiscountTotal: true,
      orderDiscountType: true,
      orderDiscountValue: true,
      orderDiscountAmount: true,
      deliveryCharge: true,
      collectable: { select: { amount: true } },
      collections: { select: { amount: true, source: true } },
      refunds: { select: { amount: true } },
      store: { select: { name: true, address: true, phone: true, code: true } },
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          sku: true,
          productTitle: true,
          variantLabel: true,
          quantity: true,
          unitPrice: true,
          discountType: true,
          discountValue: true,
          lineDiscount: true,
          lineTotal: true,
        },
      },
    },
  });
  if (!order) return null;

  const customerCollectable = dec(order.collectable?.amount ?? 0);
  // Collections are the authoritative record of money received; refunds are
  // their own records, so paid and refunded never have to be inferred.
  const collectedAmount = sum(order.collections.map((collection) => collection.amount));
  const amountPaid = sum(order.collections.filter((collection) => collection.source !== 'COURIER').map((collection) => collection.amount));
  const refundedAmount = sum(order.refunds.map((refund) => refund.amount));
  // Outstanding is what is still owed to the business (cannot be negative).
  const netPaid = collectedAmount;
  const outstanding = customerCollectable.minus(netPaid);
  const change = netPaid.minus(customerCollectable);

  const isInStore = order.channel === 'IN_STORE';
  const courierCollectable = outstandingAfterCollections(customerCollectable, netPaid);

  // Payment status is a simple display label derived from saved amounts.
  let paymentStatus = 'Unpaid';
  const settled = netPaid.minus(refundedAmount);
  if (settled.greaterThanOrEqualTo(customerCollectable) && customerCollectable.greaterThan(0)) paymentStatus = 'Paid';
  else if (settled.greaterThan(0)) paymentStatus = 'Partially paid';
  if (customerCollectable.lessThanOrEqualTo(0) && settled.lessThanOrEqualTo(0)) paymentStatus = 'N/A';

  return {
    orderId: order.id,
    code: order.code,
    channel: order.channel,
    createdAt: order.createdAt.toISOString(),
    orderDate: order.orderDate.toISOString(),
    store: {
      name: order.store.name,
      address: order.store.address ?? null,
      phone: order.store.phone ?? null,
      code: order.store.code,
    },
    customer: {
      name: order.customerName,
      phone: order.customerPhone ?? null,
      altPhone: order.customerAltPhone ?? null,
      address: order.deliveryAddress ?? null,
      district: order.deliveryDistrict ?? null,
      upazila: order.deliveryUpazila ?? null,
    },
    cashierName: order.createdByName ?? null,
    items: order.lines.map((line) => ({
      id: line.id,
      sku: line.sku,
      name: line.productTitle,
      variantLabel: line.variantLabel ?? null,
      quantity: line.quantity,
      unitPrice: moneyStr(line.unitPrice),
      discountType: line.discountType ?? null,
      discountValue: line.discountValue?.toString() ?? null,
      lineDiscount: moneyStr(line.lineDiscount),
      lineTotal: moneyStr(line.lineTotal),
    })),
    grossAmount: moneyStr(order.grossAmount),
    lineDiscountTotal: moneyStr(order.lineDiscountTotal),
    orderDiscountType: order.orderDiscountType ?? null,
    orderDiscountValue: order.orderDiscountValue?.toString() ?? null,
    orderDiscountAmount: moneyStr(order.orderDiscountAmount),
    deliveryCharge: moneyStr(order.deliveryCharge),
    customerCollectable: moneyStr(customerCollectable),
    amountPaid: moneyStr(amountPaid),
    collectedAmount: moneyStr(collectedAmount),
    refundedAmount: moneyStr(refundedAmount),
    outstandingAmount: outstanding.greaterThan(0) ? moneyStr(outstanding) : '0.00',
    changeAmount: change.greaterThan(0) ? moneyStr(change) : '0.00',
    courierCollectableAmount: moneyStr(courierCollectable),
    isInStore,
    status: order.status,
    paymentStatus,
  };
}
