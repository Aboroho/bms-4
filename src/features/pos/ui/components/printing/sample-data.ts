import { computeEan13CheckDigit } from '@/lib/ean13-svg';
import { dec, money } from '@/lib/money';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { PriceTagLabelData } from '@/features/pos/ui/components/print-documents/price-tag-document';

/**
 * Test data for the printing workspace.
 *
 * None of this is ever persisted: it exists only so a customization can be
 * judged against realistic, editable records — long names, long addresses,
 * many line items, repeated labels — before a real document is printed.
 */

export type InvoiceSampleItem = {
  id: string;
  name: string;
  sku: string;
  variantLabel: string;
  quantity: number;
  unitPrice: string;
  discountType: 'FIXED' | 'PERCENT' | null;
  discountValue: string;
  lineDiscount: string;
};

export type InvoiceSampleData = {
  code: string;
  customerName: string;
  customerPhone: string;
  customerAltPhone: string;
  customerAddress: string;
  customerDistrict: string;
  cashierName: string;
  storeName: string;
  storeAddress: string;
  storePhone: string;
  items: InvoiceSampleItem[];
  deliveryCharge: string;
  orderDiscountType: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue: string;
  amountPaid: string;
  collectedAmount: string;
  refundedAmount: string;
  isInStore: boolean;
  footerMessage: string;
  footerNote: string;
};

export function sampleItem(index: number): InvoiceSampleItem {
  return {
    id: `sample-item-${index}-${Math.random().toString(36).slice(2, 7)}`,
    name: 'Sample product',
    sku: `SKU-${String(index).padStart(3, '0')}`,
    variantLabel: '',
    quantity: 1,
    unitPrice: '500.00',
    discountType: null,
    discountValue: '',
    lineDiscount: '0.00',
  };
}

export const DEFAULT_INVOICE_SAMPLE: InvoiceSampleData = {
  code: 'ORD-20261219-0001',
  customerName: 'Rahima Begum',
  customerPhone: '01711223344',
  customerAltPhone: '',
  customerAddress: 'House 12, Road 4, Bogura Sadar',
  customerDistrict: 'Bogura',
  cashierName: 'Sales staff',
  storeName: 'Main Showroom',
  storeAddress: 'Station Road, Bogura',
  storePhone: '01700000000',
  items: [
    { id: 'inv-1', name: 'Running Shoe', sku: 'SHOE-RED-42', variantLabel: 'Red / 42', quantity: 2, unitPrice: '2490.00', discountType: null, discountValue: '', lineDiscount: '0.00' },
    { id: 'inv-2', name: 'Leather Bag', sku: 'BAG-BLK-01', variantLabel: 'Black', quantity: 1, unitPrice: '3500.00', discountType: 'FIXED', discountValue: '200', lineDiscount: '200.00' },
    { id: 'inv-3', name: 'Cotton Socks', sku: 'SOCK-WHT-F', variantLabel: 'White / Free', quantity: 3, unitPrice: '150.00', discountType: null, discountValue: '', lineDiscount: '0.00' },
  ],
  deliveryCharge: '60.00',
  orderDiscountType: 'FIXED',
  orderDiscountValue: '100',
  amountPaid: '5000.00',
  collectedAmount: '5000.00',
  refundedAmount: '0.00',
  isInStore: true,
  footerMessage: 'Thank you for shopping with us.',
  footerNote: 'Exchange within 7 days with this receipt.',
};

/** A deliberately hostile record: very long values and many lines. */
export const LONG_INVOICE_SAMPLE: InvoiceSampleData = {
  ...DEFAULT_INVOICE_SAMPLE,
  code: 'ORD-20261219-000123456789',
  customerName: 'Mohammad Abdur Rahman Chowdhury Talukder',
  customerAddress: 'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division',
  storeAddress: 'Level 3, Rahim Plaza, Kazi Nazrul Islam Avenue, Bangla Motor, Dhaka 1000',
  footerNote: 'Returns accepted within 7 days only with the original packaging, tags and this printed receipt.\nCell: 01700-000000, 9am to 9pm.',
  items: Array.from({ length: 12 }, (_, index) => ({
    id: `long-${index}`,
    name: `Very long product title that wraps across lines ${index + 1} — premium edition with accessories`,
    sku: `LONG-SKU-${String(index + 1).padStart(3, '0')}-EXTRA-LONG-SUFFIX`,
    variantLabel: 'Midnight Blue / Extra Large / Limited',
    quantity: index + 1,
    unitPrice: '1290.00',
    discountType: index % 3 === 0 ? 'PERCENT' : null,
    discountValue: index % 3 === 0 ? '10' : '',
    lineDiscount: index % 3 === 0 ? '129.00' : '0.00',
  })),
};

export function invoiceSampleToViewModel(sample: InvoiceSampleData): OrderInvoiceViewModel {
  const items = sample.items.map((item) => {
    const gross = dec(item.unitPrice).times(item.quantity);
    const discount = dec(item.lineDiscount);
    return {
      id: item.id,
      sku: item.sku,
      name: item.name,
      variantLabel: item.variantLabel || null,
      quantity: item.quantity,
      unitPrice: money(dec(item.unitPrice)).toString(),
      discountType: item.discountType,
      discountValue: item.discountValue || null,
      lineDiscount: money(discount).toString(),
      lineTotal: money(gross.minus(discount)).toString(),
    };
  });
  const grossAmount = items.reduce((total, item) => total.plus(dec(item.unitPrice).times(item.quantity)), dec(0));
  const lineDiscountTotal = items.reduce((total, item) => total.plus(dec(item.lineDiscount)), dec(0));
  const orderDiscountAmount = sample.orderDiscountType === 'PERCENT'
    ? dec(sample.orderDiscountValue || 0).div(100).times(grossAmount.minus(lineDiscountTotal))
    : dec(sample.orderDiscountType ? sample.orderDiscountValue || 0 : 0);
  const customerCollectable = grossAmount.minus(lineDiscountTotal).minus(orderDiscountAmount).plus(dec(sample.deliveryCharge || 0));
  const collected = dec(sample.collectedAmount || 0);
  const amountPaid = dec(sample.amountPaid || 0);
  const refunded = dec(sample.refundedAmount || 0);
  const outstanding = customerCollectable.minus(collected);
  const change = collected.minus(customerCollectable);
  const settled = collected.minus(refunded);
  const paymentStatus = customerCollectable.lessThanOrEqualTo(0) && settled.lessThanOrEqualTo(0)
    ? 'N/A'
    : settled.greaterThanOrEqualTo(customerCollectable) && customerCollectable.greaterThan(0)
      ? 'Paid'
      : settled.greaterThan(0)
        ? 'Partially paid'
        : 'Unpaid';

  return {
    orderId: 'sample-order',
    code: sample.code,
    channel: sample.isInStore ? 'IN_STORE' : 'FACEBOOK',
    createdAt: new Date('2026-12-19T10:30:00.000Z').toISOString(),
    orderDate: new Date('2026-12-19T10:30:00.000Z').toISOString(),
    store: { name: sample.storeName, address: sample.storeAddress, phone: sample.storePhone, code: 'MAIN' },
    customer: {
      name: sample.customerName,
      phone: sample.customerPhone || null,
      altPhone: sample.customerAltPhone || null,
      address: sample.customerAddress || null,
      district: sample.customerDistrict || null,
      upazila: null,
    },
    cashierName: sample.cashierName || null,
    items,
    grossAmount: money(grossAmount).toString(),
    lineDiscountTotal: money(lineDiscountTotal).toString(),
    orderDiscountType: sample.orderDiscountType,
    orderDiscountValue: sample.orderDiscountType ? sample.orderDiscountValue || '0' : null,
    orderDiscountAmount: money(orderDiscountAmount).toString(),
    deliveryCharge: money(dec(sample.deliveryCharge || 0)).toString(),
    customerCollectable: money(customerCollectable).toString(),
    amountPaid: money(amountPaid).toString(),
    collectedAmount: money(collected).toString(),
    refundedAmount: money(refunded).toString(),
    outstandingAmount: outstanding.greaterThan(0) ? money(outstanding).toString() : '0.00',
    changeAmount: change.greaterThan(0) ? money(change).toString() : '0.00',
    courierCollectableAmount: outstanding.greaterThan(0) ? money(outstanding).toString() : '0.00',
    isInStore: sample.isInStore,
    status: 'DELIVERED',
    paymentStatus,
  };
}

// ---------------------------------------------------------------------------
// Courier label samples
// ---------------------------------------------------------------------------

export type CourierSampleItem = { sku: string; quantity: number; unitPrice: string; lineTotal: string };

export type CourierSampleOrder = {
  id: string;
  code: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  courierName: string;
  consignmentId: string;
  codAmount: string;
  /** Courier booking date shown beneath the order number (ISO), or null. */
  bookedAt: string | null;
  items: CourierSampleItem[];
};

export type CourierSampleData = { orders: CourierSampleOrder[] };

export function courierSampleItem(sku = 'SKU-NEW-01'): CourierSampleItem {
  return { sku, quantity: 1, unitPrice: '500.00', lineTotal: '500.00' };
}

/** Sample line total derived from the editable unit price and quantity. */
export function courierSampleLineTotal(unitPrice: string, quantity: number): string {
  return money(dec(unitPrice || 0).times(Math.max(1, quantity))).toString();
}

export const DEFAULT_COURIER_SAMPLE: CourierSampleData = {
  orders: [
    {
      id: 'sample-courier-1',
      code: 'ORD-20261219-0001',
      customerName: 'Rahima Begum',
      customerPhone: '01711223344',
      customerAddress: 'House 12, Road 4, Bogura Sadar, Bogura',
      courierName: 'Steadfast',
      consignmentId: 'SF-78451236',
      codAmount: '1250.00',
      bookedAt: '2026-12-18T04:30:00.000Z',
      items: [
        { sku: 'SHOE-RED-42', quantity: 1, unitPrice: '900.00', lineTotal: '900.00' },
        { sku: 'SOCK-WHT-F', quantity: 2, unitPrice: '150.00', lineTotal: '300.00' },
      ],
    },
    {
      id: 'sample-courier-2',
      code: 'ORD-20261219-0002',
      customerName: 'Mohammad Abdur Rahman Chowdhury Talukder',
      customerPhone: '01999887766',
      customerAddress: 'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar',
      courierName: 'Pathao Courier',
      consignmentId: 'PTH-2026-00000000123456',
      codAmount: '0.00',
      bookedAt: '2026-12-18T09:15:00.000Z',
      items: [{ sku: 'PREPAID-ORDER-ITEM', quantity: 1, unitPrice: '2200.00', lineTotal: '2200.00' }],
    },
    {
      id: 'sample-courier-3',
      code: 'ORD-20261219-0003',
      customerName: 'Sabbir Ahmed',
      customerPhone: '01555443322',
      customerAddress: 'Village Chawkbazar, Post Office Kahaloo, District Bogura',
      courierName: 'Steadfast',
      consignmentId: 'SF-78451238',
      codAmount: '8420.50',
      bookedAt: '2026-12-19T05:45:00.000Z',
      // Enough rows to force continuation pages on the default 100 × 50 mm label.
      items: Array.from({ length: 14 }, (_, index) => ({
        sku: `LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGH`,
        quantity: (index % 3) + 1,
        unitPrice: '600.00',
        lineTotal: String(600 * ((index % 3) + 1)) + '.00',
      })),
    },
  ],
};

export function courierSampleToPrintRow(order: CourierSampleOrder, brandName: string): CourierInvoicePrintRow {
  return {
    id: order.id,
    code: order.code,
    status: 'READY_TO_DISPATCH',
    storeName: 'Main Showroom',
    brandName: brandName.trim() || 'Main Showroom',
    customerName: order.customerName,
    customerPhone: order.customerPhone || null,
    customerAddress: order.customerAddress,
    courierName: order.courierName,
    consignmentId: order.consignmentId,
    codAmount: order.codAmount,
    bookedAt: order.bookedAt,
    items: order.items,
  };
}

// ---------------------------------------------------------------------------
// Price tag samples
// ---------------------------------------------------------------------------

export type PriceTagSample = PriceTagLabelData & { quantity: number };

function ean13(prefix12: string): string {
  const base = prefix12.padStart(12, '0').slice(0, 12);
  return `${base}${computeEan13CheckDigit(base)}`;
}

export function defaultPriceTagSamples(): PriceTagSample[] {
  return [
    { id: 'tag-1', productTitle: 'Running Shoe', variantLabel: 'Red / 42', sku: 'SHOE-RED-42', barcode: ean13('200000000011'), price: '2490.00', quantity: 2 },
    { id: 'tag-2', productTitle: 'Leather Bag', variantLabel: 'Black', sku: 'BAG-BLK-01', barcode: ean13('200000000022'), price: '3500.00', quantity: 1 },
    { id: 'tag-3', productTitle: 'Premium Executive Laptop Backpack With Trolley Sleeve', variantLabel: 'Charcoal / Extra Large', sku: 'BAG-PREMIUM-EXEC-XL-CHARCOAL', barcode: ean13('200000000033'), price: '12500.00', quantity: 1 },
    { id: 'tag-4', productTitle: 'Cotton Socks', variantLabel: 'White / Free', sku: 'SOCK-WHT-F', barcode: ean13('200000000044'), price: '150.00', quantity: 3 },
  ];
}

export const DEFAULT_PRICE_TAG_SAMPLES: PriceTagSample[] = defaultPriceTagSamples();

/** Generic text-row sample: the literal rows a text-row label prints. */
export type TextRowSample = { id: string; rows: string[]; quantity: number };

export function defaultTextRowSamples(rowsPerLabel: 1 | 2): TextRowSample[] {
  if (rowsPerLabel === 1) {
    return [
      { id: 'text-row-1', rows: ['Sample line 1'], quantity: 1 },
      { id: 'text-row-2', rows: ['Sample line 2'], quantity: 2 },
      { id: 'text-row-3', rows: ['A somewhat longer sample line for overflow checking'], quantity: 1 },
    ];
  }
  return [
    { id: 'text-row-1', rows: ['Sample row 1 · A', 'Sample row 2 · A'], quantity: 1 },
    { id: 'text-row-2', rows: ['Sample row 1 · B', 'Sample row 2 · B'], quantity: 2 },
    { id: 'text-row-3', rows: ['A somewhat longer first sample row for overflow checking', 'Second row'], quantity: 1 },
  ];
}
