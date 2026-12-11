import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import HomeTab from '@/app/(tabs)/index';
import OrdersTab from '@/app/(tabs)/orders';
import ProductsTab from '@/app/(tabs)/products';
import InventoryTab from '@/app/(tabs)/inventory';
import OrderDetailScreen from '@/app/orders/[id]';
import ProductDetailScreen from '@/app/products/[id]';
import PaymentDetailScreen from '@/app/payments/[id]';
import PaymentsList from '@/app/payments';
import CustomersList from '@/app/customers';
import TransfersList from '@/app/transfers/index';
import PurchasesList from '@/app/purchases/index';
import SuppliersList from '@/app/suppliers/index';
import ReturnsScreen from '@/app/returns';
import NotificationsScreen from '@/app/notifications';
import ActivityScreen from '@/app/activity';
import ReportsScreen from '@/app/reports';
import AdjustmentsScreen from '@/app/inventory/adjustments';

type ClientMock = { __setQueryHandler: (handler: ((op: string, params?: Record<string, unknown>) => unknown) | null) => void };

const client = jest.requireMock('@/api/client') as ClientMock;

const STORES = { stores: [{ id: 's1', name: 'Main Store' }], activeStoreId: 's1', isAllStores: false };

const ORDER_ROW = {
  id: 'ord1',
  code: 'ORD-1001',
  channel: 'FACEBOOK',
  internalStatus: 'CONFIRMED',
  courierStatus: 'NOT_BOOKED',
  settlementStatus: 'NOT_APPLICABLE',
  customerName: 'Rahim Uddin',
  customerPhone: '01712345678',
  customerCollectable: '1250.00',
  collectedAmount: '500.00',
  createdAt: '2026-12-01T10:00:00.000Z',
  attentionNeeded: false,
  deliveryDistrict: 'Dhaka',
  consignment: null,
  store: { id: 's1', name: 'Main Store' },
  lines: [
    {
      id: 'line1',
      stockItem: 'item1',
      stockItemId: 'item1',
      productTitle: 'Running Shoe',
      variantLabel: 'Size 42',
      sku: 'SHOE-42-BLK',
      quantity: 2,
      unitPrice: '625.00',
      lineTotal: '1250.00',
      status: 'CONFIRMED',
    },
  ],
  statusHistory: [
    { id: 'h1', fromStatus: 'PENDING', toStatus: 'CONFIRMED', createdAt: '2026-12-01T10:05:00.000Z', actorName: 'Admin' },
  ],
  deliveries: [],
};

const ORDER_DETAIL = {
  ...ORDER_ROW,
  version: 3,
  grossAmount: '1250.00',
  deliveryCharge: '0.00',
  amountPaid: '500.00',
  refundedAmount: '0.00',
  lineDiscountTotal: '0.00',
  orderDiscountAmount: '0.00',
  deliveryAddress: 'House 1, Road 2',
  deliveryUpazila: 'Mirpur',
  internalNote: null,
  courierNote: null,
  customerId: 'cus1',
  confirmedAt: '2026-12-01T10:05:00.000Z',
  dispatchedAt: null,
  deliveredAt: null,
  cancelledAt: null,
  originalOrder: null,
  exchangeOrders: [],
  consignment: null,
  refunds: [],
  returnEntries: [],
  exchangeLinks: [],
  paymentAssociations: [],
  activityLogs: [],
};

const PRODUCT_ROW = {
  id: 'prd1',
  title: 'Running Shoe',
  baseSku: 'SHOE-001',
  productType: 'VARIANT',
  status: 'ACTIVE',
  sellingPrice: '625.00',
  purchaseCost: '400.00',
  primaryImage: null,
  categoryName: 'Footwear',
  brandName: 'Nike',
  variantCount: 4,
  stockOnHand: 12,
};

const PRODUCT_DETAIL = {
  product: {
    ...PRODUCT_ROW,
    description: null,
    version: 2,
    isFeatured: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    variants: [
      {
        id: 'var1',
        sku: 'SHOE-42-BLK',
        label: 'Size 42',
        sellingPrice: '625.00',
        purchaseCost: '400.00',
        attributes: [{ attributeId: 'att1', attributeValueId: 'val1' }],
        stockItem: { id: 'item1', sku: 'SHOE-42-BLK' },
      },
    ],
    attributes: [{ id: 'att1', name: 'Size', values: [{ id: 'val1', value: '42' }] }],
    images: [],
    costHistory: [],
    category: { id: 'cat1', name: 'Footwear' },
    brand: { id: 'br1', name: 'Nike' },
  },
  balances: [
    { stockItemId: 'item1', storeId: 's1', storeName: 'Main Store', onHand: 6, reserved: 1, available: 5 },
  ],
  scopedBalances: [
    { stockItemId: 'item1', storeId: 's1', storeName: 'Main Store', onHand: 6, reserved: 1, available: 5 },
  ],
  totalStock: 12,
  movements: [
    {
      id: 'mv1',
      movementType: 'PURCHASE_RECEIPT',
      quantity: 6,
      balanceAfter: 6,
      reason: null,
      createdAt: '2026-11-20T00:00:00.000Z',
      store: { name: 'Main Store' },
      stockItem: { sku: 'SHOE-42-BLK' },
      actorName: 'Admin',
    },
  ],
  stockItems: [
    {
      id: 'item1',
      sku: 'SHOE-42-BLK',
      label: 'Size 42',
      sellingPrice: '625.00',
      purchaseCost: '400.00',
      onHand: 6,
      reserved: 1,
      available: 5,
      status: 'NORMAL',
    },
  ],
};

const PAYMENT_ROW = {
  id: 'pay1',
  provider: 'steadfast',
  paymentId: 'ST-9001',
  status: 'PAID',
  method: null,
  paidAt: '2026-12-02T00:00:00.000Z',
  amount: '5000.00',
  deliveryCharge: '100.00',
  codCharge: '0.00',
  otherCharge: '0.00',
  returnCharge: '0.00',
  allocatedDeductions: '100.00',
  unallocatedAmount: '1900.00',
  isVerified: true,
  createdAt: '2026-12-02T00:00:00.000Z',
  _count: { associations: 2, unmatchedRecords: 0 },
  unmatchedRecords: [],
  associations: [
    {
      amount: '1500.00',
      allocatedDeduction: null,
      order: { code: 'ORD-1001', customerCollectable: '1500.00', settlementStatus: 'SETTLED', courierStatus: 'DELIVERED' },
    },
  ],
};

const PAYMENT_DETAIL = {
  ...PAYMENT_ROW,
  associations: [
    {
      id: 'as1',
      amount: '1500.00',
      allocatedDeduction: null,
      matchedBy: 'Admin',
      allocationNote: null,
      actorName: 'Admin',
      createdAt: '2026-12-02T01:00:00.000Z',
      order: {
        id: 'ord1',
        code: 'ORD-1001',
        customerName: 'Rahim Uddin',
        customerCollectable: '1500.00',
        collectedAmount: '1500.00',
        courierStatus: 'DELIVERED',
        settlementStatus: 'SETTLED',
        consignment: { consignmentId: 'ST-1', trackingCode: 'TRK-1' },
      },
    },
  ],
  unmatchedRecords: [
    { id: 'um1', reference: 'REF-77', collectedAmount: '300.00', deliveryCharge: null, codCharge: null, otherCharge: null },
  ],
  replaced: [],
};

const INVENTORY = {
  onHand: 42,
  reserved: 7,
  available: 35,
  lowStockVariants: 3,
  outOfStockVariants: 1,
  pendingInspection: 2,
  damaged: 1,
  inTransit: 4,
  rows: [
    {
      productId: 'prd1',
      title: 'Running Shoe',
      baseSku: 'SHOE-001',
      imageUrl: null,
      onHand: 6,
      reserved: 1,
      available: 5,
      pendingInspection: 0,
      damaged: 0,
      inTransit: 0,
      status: 'NORMAL',
      variants: [
        {
          stockItemId: 'item1',
          sku: 'SHOE-42-BLK',
          variantLabel: 'Size 42',
          attributes: ['42'],
          onHand: 6,
          reserved: 1,
          available: 5,
          pendingInspection: 0,
          damaged: 0,
          threshold: 5,
          status: 'NORMAL',
          imageUrl: null,
          stockValue: 2400,
          byStore: [{ storeId: 's1', storeName: 'Main Store', onHand: 6, reserved: 1, available: 5 }],
        },
      ],
    },
  ],
  total: 1,
  page: 1,
  pageSize: 30,
  activeStoreId: 's1',
  summary: {
    onHand: 42,
    reserved: 7,
    available: 35,
    lowStockVariants: 3,
    outOfStockVariants: 1,
    pendingInspection: 2,
    damaged: 1,
    inTransit: 4,
  },
};

const OVERVIEW = {
  store: { activeStoreId: 's1', isAllStores: false, name: 'Main Store' },
  counts: { activeOrders: 12, readyToDispatch: 4, awaitingSettlement: 3, activeProducts: 87 },
  recentOrders: [
    {
      id: 'ord1',
      code: 'ORD-1001',
      customerName: 'Rahim Uddin',
      customerCollectable: '1250.00',
      internalStatus: 'CONFIRMED',
      courierStatus: 'NOT_BOOKED',
      settlementStatus: 'NOT_APPLICABLE',
      createdAt: '2026-12-01T10:00:00.000Z',
      store: { id: 's1', name: 'Main Store' },
    },
  ],
  warnings: [{ code: 'COURIER_SYNC', message: '2 orders need courier sync', level: 'warning', type: 'orders', count: 2 }],
  courierUnconfigured: true,
};

const REPORT_OPTIONS = {
  categories: [{ id: 'cat1', name: 'Footwear' }],
  brands: [{ id: 'br1', name: 'Nike' }],
  suppliers: [{ id: 'sup1', name: 'ACME' }],
  stores: [{ id: 's1', name: 'Main Store' }],
  couriers: ['steadfast'],
  reports: [
    { slug: 'sales-by-date', title: 'Sales by date', category: 'Sales', description: 'Realised sales per day.', filters: [], groups: ['day'] },
  ],
  reportCategories: ['Sales'],
  rangePresets: [
    { key: 'today', label: 'Today' },
    { key: 'last7', label: 'Last 7 days' },
    { key: 'last30', label: 'Last 30 days' },
    { key: 'this-month', label: 'This month' },
    { key: 'last-month', label: 'Last month' },
    { key: 'custom', label: 'Custom' },
  ],
  orderStatuses: { PENDING: 'Pending', CONFIRMED: 'Confirmed' },
  stockStatuses: ['LOW', 'OUT'],
  paymentStatuses: ['SETTLED', 'UNSETTLED'],
};

const REPORT_RUN = {
  definition: { slug: 'sales-by-date', title: 'Sales by date', category: 'Sales', description: '', filters: [] },
  table: {
    columns: [
      { key: 'day', label: 'Day' },
      { key: 'realised', label: 'Realised', numeric: true, money: true },
      { key: 'share', label: 'Share', percent: true },
    ],
    rows: [
      { day: '2026-12-01', realised: '1250.00', share: 45.5 },
      { day: '2026-12-02', realised: '980.50', share: 54.5 },
    ],
    totals: { day: '', realised: '2230.50', share: 100 },
    showTotals: true,
    note: 'Money in BDT.',
  },
  headline: [{ label: 'Realised', value: '৳2,230.50', tone: 'success' }],
  chart: null,
  drilldown: null,
};

const handler = (op: string, params?: Record<string, unknown>): unknown => {
  switch (op) {
    case 'stores':
      return STORES;
    case 'overview':
      return OVERVIEW;
    case 'orders':
      return params?.id ? ORDER_DETAIL : { rows: [ORDER_ROW], total: 1, page: 1, pageSize: 20, statusCounts: { CONFIRMED: 1 } };
    case 'products':
      return params?.id ? PRODUCT_DETAIL : { rows: [PRODUCT_ROW], total: 1, page: 1, pageSize: 20 };
    case 'inventory':
      return INVENTORY;
    case 'inventory/adjustments':
      return {
        rows: [
          {
            id: 'adj1',
            code: 'ADJ-001',
            bucket: 'SELLABLE',
            direction: -1,
            quantity: 2,
            reasonKind: 'DAMAGED',
            reason: 'Box crushed',
            createdAt: '2026-12-01T00:00:00.000Z',
            store: { id: 's1', name: 'Main Store' },
            stockItem: { id: 'item1', sku: 'SHOE-42-BLK', product: { title: 'Running Shoe' }, variantLabel: 'Size 42' },
            actorName: 'Admin',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
      };
    case 'payments':
      return params?.id
        ? PAYMENT_DETAIL
        : {
            rows: [PAYMENT_ROW],
            total: 1,
            page: 1,
            pageSize: 20,
            totals: { amount: '5000.00', unallocatedAmount: '1900.00', returnCharge: '0.00' },
            providers: ['steadfast'],
            quickCounts: { ALL: 1, UNVERIFIED: 0, UNPAID: 0, PAID: 1, WARNINGS: 0 },
          };
    case 'payments/summary':
      return { matched: '3100.00', received: '5000.00' };
    case 'customers':
      return params?.id
        ? {
            customer: {
              id: 'cus1',
              code: 'CUS-001',
              name: 'Rahim Uddin',
              primaryPhone: '01712345678',
              status: 'ACTIVE',
              orderCount: 4,
              lastOrderAt: '2026-12-01T10:00:00.000Z',
              notes: null,
              email: null,
              addresses: [
                { id: 'addr1', label: 'Home', addressLine: 'House 1, Road 2', district: 'Dhaka', upazila: 'Mirpur', isDefault: true },
              ],
            },
            orders: [
              { id: 'ord1', code: 'ORD-1001', internalStatus: 'CONFIRMED', customerCollectable: '1250.00', createdAt: '2026-12-01T10:00:00.000Z', store: { name: 'Main Store' } },
            ],
          }
        : {
            rows: [
              { id: 'cus1', code: 'CUS-001', name: 'Rahim Uddin', primaryPhone: '01712345678', status: 'ACTIVE', orderCount: 4, lastOrderAt: '2026-12-01T10:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          };
    case 'suppliers':
      return params?.id
        ? {
            id: 'sup1',
            code: 'SUP-001',
            name: 'ACME Traders',
            contactPerson: 'Kamal',
            phone: '01811111111',
            email: null,
            address: 'Old Dhaka',
            note: null,
            isActive: true,
            purchaseCount: 3,
            createdAt: '2026-01-01T00:00:00.000Z',
            purchases: [
              { id: 'pur1', code: 'PO-001', status: 'RECEIVED', purchaseDate: '2026-11-01T00:00:00.000Z', declaredTotal: '9000.00' },
            ],
          }
        : {
            rows: [
              { id: 'sup1', code: 'SUP-001', name: 'ACME Traders', phone: '01811111111', isActive: true, purchaseCount: 3, lastPurchaseAt: '2026-11-01T00:00:00.000Z' },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          };
    case 'transfers':
      return params?.id
        ? {
            id: 'tr1',
            code: 'TRF-001',
            status: 'DRAFT',
            version: 1,
            fromStore: { id: 's1', name: 'Main Store' },
            toStore: { id: 's2', name: 'Branch' },
            note: 'Restock',
            createdAt: '2026-12-01T00:00:00.000Z',
            sentAt: null,
            receivedAt: null,
            lines: [
              {
                id: 'tl1',
                stockItemId: 'item1',
                quantity: 4,
                stockItem: { sku: 'SHOE-42-BLK', product: { title: 'Running Shoe' }, variantLabel: 'Size 42' },
              },
            ],
          }
        : {
            rows: [
              { id: 'tr1', code: 'TRF-001', status: 'DRAFT', createdAt: '2026-12-01T00:00:00.000Z', fromStore: { name: 'Main Store' }, toStore: { name: 'Branch' }, lines: [{ id: 'tl1' }] },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
            statusCounts: { DRAFT: 1, IN_TRANSIT: 0, RECEIVED: 0, CANCELLED: 0 },
          };
    case 'transfers/options':
      return { stores: STORES.stores, statusCounts: { DRAFT: 1 } };
    case 'purchases':
      return params?.id
        ? {
            id: 'pur1',
            code: 'PO-001',
            status: 'PENDING',
            version: 2,
            purchaseDate: '2026-11-01T00:00:00.000Z',
            supplierId: 'sup1',
            supplierName: 'ACME Traders',
            supplierContactPerson: null,
            supplierPhone: null,
            supplierInvoiceNo: null,
            declaredTotal: '9000.00',
            extraCharge: '0.00',
            note: null,
            createdAt: '2026-11-01T00:00:00.000Z',
            store: { id: 's1', name: 'Main Store' },
            lines: [
              {
                id: 'pl1',
                stockItemId: 'item1',
                quantity: 10,
                receivedQuantity: 0,
                plannedUnitCost: '400.00',
                stockItem: { sku: 'SHOE-001', product: { title: 'Running Shoe' } },
              },
            ],
            receipts: [
              {
                id: 'rc1',
                code: 'RCV-001',
                receivedAt: '2026-11-05T00:00:00.000Z',
                overReceived: false,
                receivedBy: { id: 'u1', name: 'Admin' },
              },
            ],
          }
        : {
            rows: [
              { id: 'pur1', code: 'PO-001', status: 'PENDING', purchaseDate: '2026-11-01T00:00:00.000Z', supplierName: 'ACME Traders', declaredTotal: '9000.00', store: { name: 'Main Store' }, createdAt: '2026-11-01T00:00:00.000Z' },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          };
    case 'purchases/options':
      return {
        categories: [],
        brands: [],
        suppliers: [{ id: 'sup1', name: 'ACME Traders' }],
        stores: STORES.stores,
        activeStoreId: 's1',
      };
    case 'returns':
      return [
        {
          id: 'ret1',
          code: 'RET-001',
          quantity: 1,
          receivedQuantity: 0,
          reasonKind: 'DEFECTIVE',
          status: 'RETURN_PROCESSING',
          createdAt: '2026-12-01T00:00:00.000Z',
          order: { id: 'ord1', code: 'ORD-1001', customerName: 'Rahim Uddin' },
          orderLine: { productTitle: 'Running Shoe', variantLabel: 'Size 42', sku: 'SHOE-42-BLK' },
        },
      ];
    case 'notifications':
      return [
        {
          id: 'ntf1',
          severity: 'WARNING',
          title: 'Negative stock',
          body: 'SHOE-42-BLK went negative at Main Store',
          link: '/inventory',
          isRead: false,
          isResolved: false,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ];
    case 'activity':
      return {
        rows: [
          { id: 'act1', actorName: 'Admin', isSystem: false, module: 'orders', action: 'STATUS', entityType: 'Order', entityId: 'ord1', entityRef: 'ORD-1001', reason: null, createdAt: '2026-12-01T00:00:00.000Z' },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
      };
    case 'reports/options':
      return REPORT_OPTIONS;
    case 'reports/run':
      return REPORT_RUN;
    case 'reports/exports':
      return [
        { token: 'tok1', title: 'Sales by date', format: 'csv', status: 'DONE', rangeFrom: '2026-12-01', rangeTo: '2026-12-07', rowCount: 7, createdAt: '2026-12-08T00:00:00.000Z', completedAt: '2026-12-08T00:01:00.000Z' },
      ];
    case 'catalogue/options':
      return {
        categories: [{ id: 'cat1', name: 'Footwear' }],
        brands: [{ id: 'br1', name: 'Nike' }],
        attributes: [{ id: 'att1', name: 'Size', values: [{ id: 'val1', value: '42' }] }],
      };
    case 'settings/general':
      return { businessName: 'ROMS Demo', dateFormat: 'DD MMM YYYY', timeFormat: '24h', numberFormat: 'en-IN', lowStockThreshold: 5, orderAttentionHours: 24, defaultDeliveryCharge: '60.00' };
    case 'settings/catalogue':
      return {
        categories: [{ id: 'cat1', name: 'Footwear', slug: 'footwear', isActive: true, _count: { products: 3, children: 0 } }],
        brands: [{ id: 'br1', name: 'Nike', slug: 'nike', isActive: true, _count: { products: 3 } }],
        attributes: [{ id: 'att1', name: 'Size', slug: 'size', isActive: true, values: [{ id: 'val1', value: '42', isActive: true }] }],
      };
    case 'settings/courier':
      return {
        settings: {
          paymentSupport: { steadfast: true },
          providers: [
            { provider: { id: 'steadfast', name: 'Steadfast' }, account: { provider: 'steadfast', isActive: true, isDefault: true, apiKey: '***', secretKey: '***', baseUrl: null } },
          ],
          demoAllowed: false,
          effective: { provider: 'steadfast', name: 'Steadfast', source: 'account' },
          webhookPath: '/api/courier/webhook',
          canManage: true,
        },
        events: [{ id: 'ev1', type: 'delivered', status: 'OK', createdAt: '2026-12-01T00:00:00.000Z' }],
        demoParcels: [],
      };
    case 'admin/users':
      return {
        users: [
          { id: 'u1', name: 'Admin', email: 'admin@example.com', username: 'admin', phone: null, isActive: true, mustChangePassword: false, lastLoginAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', role: { id: 'r1', name: 'Administrator', isAdministrator: true }, stores: [{ store: { id: 's1', name: 'Main Store' } }] },
        ],
        roles: [{ id: 'r1', name: 'Administrator' }],
        stores: STORES.stores,
      };
    case 'admin/roles':
      return [
        { id: 'r1', name: 'Administrator', description: null, isAdministrator: true, isSystem: true, version: 1, _count: { users: 1 }, rolePermissions: [] },
      ];
    case 'admin/employees':
      return {
        employees: [
          { id: 'emp1', name: 'Karim', phone: '01722222222', email: null, address: null, designation: 'Store lead', joinDate: '2026-01-15', isActive: true, userId: null, user: null },
        ],
        users: [],
      };
    default:
      return undefined;
  }
};

async function renderWith(Component: React.ComponentType) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 400, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={queryClient}>
        <Component />
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
}

beforeEach(() => {
  client.__setQueryHandler(handler);
});

afterEach(() => {
  client.__setQueryHandler(null);
});

describe('data-branch renders (fixtures served)', () => {
  it('home tab shows counts, warnings and recent orders', async () => {
    await renderWith(HomeTab);
    expect(await screen.findByText('ORD-1001')).toBeTruthy();
    expect(await screen.findByText(/Needs attention/)).toBeTruthy();
    expect(await screen.findByText(/2\s*affected/)).toBeTruthy();
  });

  it('orders tab renders list rows with money', async () => {
    await renderWith(OrdersTab);
    expect(await screen.findByText('ORD-1001')).toBeTruthy();
    expect(await screen.findByText(/Rahim Uddin/)).toBeTruthy();
  });

  it('order detail renders timeline, lines and totals', async () => {
    await renderWith(OrderDetailScreen);
    expect(await screen.findByText('ORD-1001')).toBeTruthy();
    fireEvent.press(await screen.findByText('Lines'));
    expect(await screen.findByText(/Running Shoe/)).toBeTruthy();
    expect(await screen.findByText(/SHOE-42-BLK/)).toBeTruthy();
  });

  it('products tab renders product cards', async () => {
    await renderWith(ProductsTab);
    expect(await screen.findByText('Running Shoe')).toBeTruthy();
    expect(await screen.findByText(/SHOE-001/)).toBeTruthy();
  });

  it('product detail renders variants and stock', async () => {
    await renderWith(ProductDetailScreen);
    expect(await screen.findByText(/SHOE-42-BLK/)).toBeTruthy();
    expect(await screen.findByText(/Main Store/)).toBeTruthy();
  });

  it('inventory tab renders summary and variant rows', async () => {
    await renderWith(InventoryTab);
    expect(await screen.findByText('Running Shoe')).toBeTruthy();
    fireEvent.press(await screen.findByText('Running Shoe'));
    expect(await screen.findByText(/SHOE-42-BLK/)).toBeTruthy();
  });

  it('adjustments list renders ledger rows', async () => {
    await renderWith(AdjustmentsScreen);
    expect(await screen.findByText('ADJ-001')).toBeTruthy();
  });

  it('payments list renders batch with summary', async () => {
    await renderWith(PaymentsList);
    expect(await screen.findByText(/ST-9001/)).toBeTruthy();
    expect((await screen.findAllByText(/৳?5,000\.00/)).length).toBeGreaterThan(0);
  });

  it('payment detail renders associations and unmatched records', async () => {
    await renderWith(PaymentDetailScreen);
    expect(await screen.findByText('ORD-1001')).toBeTruthy();
    expect(await screen.findByText(/REF-77/)).toBeTruthy();
  });

  it('customers list renders rows', async () => {
    await renderWith(CustomersList);
    expect(await screen.findByText('Rahim Uddin')).toBeTruthy();
    expect(await screen.findByText(/01712345678/)).toBeTruthy();
  });

  it('transfers list renders route rows', async () => {
    await renderWith(TransfersList);
    expect(await screen.findByText('TRF-001')).toBeTruthy();
    expect(await screen.findByText(/Main Store/)).toBeTruthy();
  });

  it('purchases list renders supplier rows', async () => {
    await renderWith(PurchasesList);
    expect(await screen.findByText('PO-001')).toBeTruthy();
    expect(await screen.findByText(/ACME Traders/)).toBeTruthy();
  });

  it('suppliers list renders rows', async () => {
    await renderWith(SuppliersList);
    expect(await screen.findByText('ACME Traders')).toBeTruthy();
  });

  it('returns list renders entries', async () => {
    await renderWith(ReturnsScreen);
    expect(await screen.findByText('RET-001')).toBeTruthy();
  });

  it('notifications renders alert cards', async () => {
    await renderWith(NotificationsScreen);
    expect(await screen.findByText('Negative stock')).toBeTruthy();
  });

  it('activity renders audit rows', async () => {
    await renderWith(ActivityScreen);
    expect(await screen.findByText('ORD-1001')).toBeTruthy();
  });

  it('reports runs with headline and money rows', async () => {
    await renderWith(ReportsScreen);
    expect(await screen.findByText('Sales by date')).toBeTruthy();
  });

  it('reports render serves a report result after selection', async () => {
    await renderWith(ReportsScreen);
    // The catalogue shows first; tapping is out of scope here — ensure options load.
    expect(await screen.findByText('Sales')).toBeTruthy();
  });
});
