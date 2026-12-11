/**
 * Response DTOs for the documented v1 API.
 *
 * Shapes mirror the existing Next.js read models (see the repository's API.md
 * for the contract). Decimal monetary fields arrive as strings — never parse
 * them into floats for financial logic.
 */

/* ------------------------------------------------------------------ auth */

export type Me = {
  id: string;
  name: string;
  email: string;
  username: string;
  phone: string | null;
  image: string | null;
  role: { id: string; name: string; isAdministrator: boolean };
  permissions: string[];
  storeIds: string[];
  primaryStoreId: string | null;
  mustChangePassword: boolean;
  themePreference: string | null;
};

export type StoreInfo = { id: string; name: string; code?: string; isActive?: boolean };

export type StoresResponse = {
  stores: StoreInfo[];
  activeStoreId: string;
  isAllStores: boolean;
};

/* ------------------------------------------------------------- dashboard */

export type OverviewOrder = {
  id: string;
  code: string;
  customerName: string;
  customerCollectable: string;
  internalStatus: string;
  courierStatus: string;
  settlementStatus: string;
  createdAt: string;
  store?: { id?: string; name: string };
};

export type OverviewResponse = {
  store: { activeStoreId: string | null; isAllStores: boolean; name: string };
  counts: { activeOrders: number; readyToDispatch: number; awaitingSettlement: number; activeProducts: number };
  recentOrders: OverviewOrder[];
  warnings: Array<Record<string, unknown> & { message?: string; level?: string; type?: string }>;
  courierUnconfigured: boolean;
};

/* ------------------------------------------------------------- catalogue */

export type ProductStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
export type ProductType = 'REGULAR' | 'VARIANT';

export type ProductListRow = {
  id: string;
  title: string;
  baseSku: string;
  productType: ProductType;
  status: ProductStatus;
  sellingPrice: string;
  purchaseCost?: string | null;
  primaryImage: string | null;
  categoryName: string;
  brandName: string | null;
  variantCount: number;
  stockOnHand: number;
};

export type Paginated<T> = { rows: T[]; total: number; page: number; pageSize: number };

export type ProductVariant = {
  id?: string | null;
  sku: string;
  label?: string | null;
  sellingPrice?: string | null;
  purchaseCost?: string | null;
  imageUrl?: string | null;
  isActive?: boolean;
  attributes?: string[];
  onHand?: number;
  reserved?: number;
  available?: number;
  status?: string;
  stockItemId?: string;
};

export type ProductDetail = {
  product: {
    id: string;
    title: string;
    baseSku: string;
    productType: ProductType;
    status: ProductStatus;
    version?: number;
    sellingPrice: string;
    discountPrice?: string | null;
    purchaseCost?: string | null;
    description?: string | null;
    primaryImage?: string | null;
    category?: { id: string; name: string };
    categoryId?: string;
    brand?: { id: string; name: string } | null;
    brandId?: string | null;
    lowStockThreshold?: number | null;
    isFeatured?: boolean;
    attributeIds?: string[];
    /** Variant rows (id = variant id, used as `variants[].id` on update). */
    variants?: Array<{
      id: string;
      sku: string;
      label?: string | null;
      sellingPrice?: string | null;
      discountPrice?: string | null;
      purchaseCost?: string | null;
      imageUrl?: string | null;
      isActive?: boolean;
      position?: number;
      stockItem?: { id: string; sku: string } | null;
      attributes?: Array<{ attributeId: string; attributeValueId: string }>;
    }>;
    attributes?: Array<{ attributeId?: string; attributeValueId?: string; imageUrl?: string | null; [key: string]: unknown }>;
    images?: Array<{ id?: string; url: string; alt?: string | null; position?: number }>;
    costHistory?: Array<{ id: string; previousCost?: string | null; newCost?: string | null; reason?: string; changedAt?: string }>;
    stockItems?: Array<{
      id: string;
      sku: string;
      variantId?: string | null;
      label?: string | null;
      sellingPrice?: string | null;
      purchaseCost?: string | null;
      imageUrl?: string | null;
      isActive?: boolean;
      attributeValueIds?: Record<string, string>;
    }>;
    [key: string]: unknown;
  };
  balances: StockBalance[];
  scopedBalances: StockBalance[];
  totalStock: number;
  movements: MovementRow[];
};

export type StockBalance = {
  stockItemId: string;
  storeId: string;
  storeName: string;
  onHand: number;
  reserved: number;
  damaged: number;
  pendingInspection: number;
  isBusinessWideTotal?: boolean;
  isAggregateTotal?: boolean;
};

export type CatalogueAttribute = {
  id: string;
  name: string;
  values: Array<{ id: string; value: string }>;
};

export type CatalogueOptions = {
  categories: Array<{ id: string; name: string; parentId?: string | null }>;
  brands: Array<{ id: string; name: string }>;
  attributes: CatalogueAttribute[];
};

export type StockItemOption = {
  id: string;
  sku: string;
  title?: string;
  variantLabel?: string | null;
  productTitle?: string;
  sellingPrice?: string;
  purchaseCost?: string | null;
  available?: number;
  onHand?: number;
  imageUrl?: string | null;
  productId?: string;
  [key: string]: unknown;
};

/* ------------------------------------------------------------- inventory */

export type StockStatus = 'NEGATIVE' | 'OUT' | 'LOW' | 'NORMAL';

export type VariantStock = {
  stockItemId: string;
  sku: string;
  variantLabel: string | null;
  attributes: string[];
  onHand: number;
  reserved: number;
  available: number;
  pendingInspection: number;
  damaged: number;
  threshold: number | null;
  status: StockStatus;
  imageUrl: string | null;
  stockValue: number;
  byStore: Array<{ storeId: string; storeName: string; onHand: number; reserved: number; available: number }>;
};

export type ProductStockRow = {
  productId: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  onHand: number;
  reserved: number;
  available: number;
  pendingInspection: number;
  damaged: number;
  inTransit: number;
  status: StockStatus;
  stockValue?: number;
  variants: VariantStock[];
};

export type InventorySummary = {
  onHand: number;
  reserved: number;
  available: number;
  lowStockVariants: number;
  outOfStockVariants: number;
  pendingInspection: number;
  damaged: number;
  inTransit: number;
  inventoryValue?: number;
};

export type InventoryResponse = InventorySummary & {
  rows: ProductStockRow[];
  total?: number;
  page: number;
  pageSize: number;
  activeStoreId: string;
  stores?: Array<{ id: string; name: string }>;
  summary?: InventorySummary;
  storeTotals?: Array<{ id: string; name: string; onHand: number; available: number }>;
  [key: string]: unknown;
};

export type MovementRow = {
  id: string;
  movementType: string;
  quantity: number;
  balanceAfter?: number;
  reason?: string | null;
  createdAt: string;
  store?: { name: string } | null;
  stockItem?: { sku: string } | null;
  actorName?: string | null;
};

export type AdjustmentRow = {
  id: string;
  code: string;
  bucket: string;
  direction: number;
  quantity: number;
  reasonKind?: string;
  reason?: string | null;
  note?: string | null;
  createdAt: string;
  store?: { id?: string; name: string };
  stockItem?: { id?: string; sku: string; product?: { title: string }; variantLabel?: string | null };
  actorName?: string | null;
  [key: string]: unknown;
};

export type AdjustmentDetail = AdjustmentRow & {
  stockItemId?: string;
  storeId?: string;
  storeName?: string;
  sku?: string;
  beforeAfter?: { before: number; after: number };
  [key: string]: unknown;
};

/* ------------------------------------------------------------- transfers */

export type TransferStatus = 'DRAFT' | 'IN_TRANSIT' | 'RECEIVED' | 'CANCELLED';

export type TransferListRow = {
  id: string;
  code: string;
  status: TransferStatus;
  note?: string | null;
  createdAt: string;
  sentAt?: string | null;
  receivedAt?: string | null;
  fromStore: { id: string; name: string };
  toStore: { id: string; name: string };
  lines?: Array<{ id: string; stockItemId: string; quantity: number; receivedQuantity?: number; stockItem: { sku: string; product?: { title: string }; variantLabel?: string | null } }>;
  version?: number;
  [key: string]: unknown;
};

export type TransferDetail = TransferListRow & {
  version: number;
  lines: Array<{
    id: string;
    stockItemId: string;
    quantity: number;
    receivedQuantity?: number;
    stockItem?: { id?: string; sku: string; product?: { title: string }; variantLabel?: string | null; imageUrl?: string | null };
  }>;
  statusHistory?: Array<{ id: string; fromStatus?: string | null; toStatus?: string; reason?: string | null; actorName?: string | null; createdAt: string }>;
  [key: string]: unknown;
};

export type TransferOptions = {
  stores: StoreInfo[];
  statusCounts: Record<string, number>;
};

/* ------------------------------------------------------------- purchases */

export type PurchaseStatus = 'PENDING' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';

export type PurchaseListRow = {
  id: string;
  code: string;
  status: PurchaseStatus;
  purchaseDate: string;
  supplierName?: string | null;
  declaredTotal?: string | null;
  store?: { id?: string; name: string };
  createdAt: string;
  version?: number;
  [key: string]: unknown;
};

export type PurchaseLine = {
  id: string;
  purchaseLineId?: string;
  stockItemId: string;
  quantity: number;
  receivedQuantity?: number;
  plannedUnitCost?: string | null;
  actualUnitCost?: string | null;
  stockItem?: {
    id?: string;
    sku: string;
    variantLabel?: string | null;
    product?: { title: string };
    imageUrl?: string | null;
    sellingPrice?: string | null;
    purchaseCost?: string | null;
  };
  [key: string]: unknown;
};

export type PurchaseReceipt = {
  id: string;
  code?: string;
  receivedAt?: string;
  createdAt?: string;
  overReceived?: boolean;
  overReceiptReason?: string | null;
  receivedBy?: { id: string; name: string };
  lines?: Array<{ id: string; quantity: number; actualUnitCost?: string | null; lineTotal?: string | null }>;
  [key: string]: unknown;
};

export type PurchaseDetail = {
  id: string;
  code: string;
  status: PurchaseStatus;
  version: number;
  purchaseDate: string;
  storeId?: string;
  store?: { id?: string; name: string };
  supplierId?: string | null;
  supplierName?: string | null;
  supplierContactPerson?: string | null;
  supplierPhone?: string | null;
  supplierEmail?: string | null;
  supplierAddress?: string | null;
  supplierInvoiceNo?: string | null;
  declaredTotal?: string | null;
  extraCharge?: string | null;
  note?: string | null;
  createdAt: string;
  lines: PurchaseLine[];
  receipts?: PurchaseReceipt[];
  [key: string]: unknown;
};

export type PurchaseOptions = {
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  suppliers: Array<{ id: string; name: string }>;
  stores: StoreInfo[];
  activeStoreId: string;
};

/* ------------------------------------------------------------- customers */

export type CustomerStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';

export type CustomerAddress = {
  id?: string | null;
  label?: string | null;
  addressLine: string;
  district: string;
  upazila?: string | null;
  postCode?: string | null;
  isDefault?: boolean;
};

export type CustomerListRow = {
  id: string;
  code?: string;
  name: string;
  primaryPhone: string;
  altPhone?: string | null;
  email?: string | null;
  status: CustomerStatus;
  orderCount?: number | null;
  lastOrderAt?: string | null;
  createdAt: string;
  addresses?: CustomerAddress[];
  notes?: string | null;
  [key: string]: unknown;
};

export type CustomerDetail = {
  customer: CustomerListRow;
  orders: Array<{
    id: string;
    code: string;
    internalStatus: string;
    customerCollectable: string;
    createdAt: string;
    store?: { name: string };
  }>;
};

/** Payload accepted by customers/create and customers/update. */
export type CustomerPayload = {
  id?: string;
  name: string;
  primaryPhone: string;
  altPhone?: string | null;
  email?: string | null;
  notes?: string | null;
  addresses: Array<{
    id?: string;
    label?: string | null;
    addressLine: string;
    district: string;
    upazila?: string | null;
    postCode?: string | null;
    isDefault?: boolean;
  }>;
};

export type CustomerMatch = {
  id: string;
  code?: string;
  name: string;
  primaryPhone: string;
  altPhone?: string | null;
  email?: string | null;
  addresses?: CustomerAddress[];
  orderCount?: number | null;
  lastOrderAt?: string | null;
  [key: string]: unknown;
};

/* ------------------------------------------------------------- suppliers */

export type SupplierListRow = {
  id: string;
  code?: string;
  name: string;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  note?: string | null;
  isActive: boolean;
  purchaseCount?: number;
  totalPurchased?: string;
  lastPurchaseAt?: string | null;
  createdAt?: string;
  [key: string]: unknown;
};

/** Payload accepted by suppliers/create and suppliers/update. */
export type SupplierPayload = {
  name: string;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  note?: string | null;
};

export type SupplierDetail = SupplierListRow & {
  purchases?: Array<{
    id: string;
    code: string;
    status: string;
    purchaseDate: string;
    declaredTotal?: string | null;
    store?: { name: string };
  }>;
};

/* ---------------------------------------------------------------- orders */

export type InternalStatus =
  | 'PENDING' | 'PRE_ORDER' | 'ON_HOLD' | 'CONFIRMED' | 'READY_TO_DISPATCH'
  | 'DISPATCHED' | 'DELIVERED' | 'PARTIALLY_DELIVERED' | 'RETURN_PROCESSING'
  | 'RETURNED' | 'DAMAGED' | 'EXCHANGE_PROCESSING' | 'PARTIALLY_EXCHANGED'
  | 'EXCHANGED' | 'MIXED' | 'CANCELLED';

export type CourierStatus =
  | 'NOT_BOOKED' | 'BOOKED' | 'IN_TRANSIT' | 'DELIVERED'
  | 'PARTIAL_DELIVERED' | 'RETURNED' | 'CANCELLED' | 'UNKNOWN';

export type SettlementStatus = 'NOT_APPLICABLE' | 'UNSETTLED' | 'IN_PAYMENT' | 'SETTLED';

export type OrderLineStatus =
  | 'PENDING' | 'PRE_ORDER' | 'ON_HOLD' | 'CONFIRMED' | 'READY_TO_DISPATCH'
  | 'DISPATCHED' | 'DELIVERED' | 'RETURN_PROCESSING' | 'RETURNED' | 'DAMAGED'
  | 'EXCHANGE_PROCESSING' | 'EXCHANGED' | 'CANCELLED';

export type OrderChannel = 'FACEBOOK' | 'IN_STORE' | 'OTHER';

export type OrderLine = {
  id: string;
  stockItemId: string;
  productTitle: string;
  variantLabel?: string | null;
  sku: string;
  imageUrl?: string | null;
  productType?: string;
  listPrice?: string | null;
  quantity: number;
  unitPrice: string;
  productCostSnapshot?: string | null;
  isPriceOverridden?: boolean;
  discountType?: 'FIXED' | 'PERCENT' | null;
  discountValue?: string | null;
  lineDiscount?: string;
  lineTotal: string;
  status: OrderLineStatus;
  inspectionStatus?: string | null;
  returnedQuantity?: number;
  restockedQuantity?: number;
  damagedQuantity?: number;
  exchangedQuantity?: number;
  pendingInspectionQuantity?: number;
  sourceOrderLineId?: string | null;
  position?: number;
  createdAt?: string;
  stockItem?: { imageUrl?: string | null; product?: { primaryImage?: string | null } } | null;
};

export type OrderListRow = {
  id: string;
  code: string;
  channel: OrderChannel;
  internalStatus: InternalStatus;
  courierStatus: CourierStatus;
  settlementStatus: SettlementStatus;
  stockReservationHeld?: boolean;
  customerName: string;
  customerPhone?: string | null;
  customerAltPhone?: string | null;
  customerCollectable: string;
  collectedAmount?: string;
  orderDate?: string;
  createdAt: string;
  isExchange?: boolean;
  originalOrderId?: string | null;
  attentionNeeded?: boolean;
  courierSyncStatus?: string;
  deliveryDistrict?: string | null;
  deliveryUpazila?: string | null;
  consignment?: { consignmentId?: string | null; trackingCode?: string | null; provider?: string } | null;
  refunds?: Array<{ id: string }>;
  store?: { id?: string; name: string };
  lines?: OrderLine[];
  statusHistory?: Array<{ id: string; fromStatus?: string | null; toStatus: string; scope?: string; createdAt: string; actorName?: string | null }>;
  deliveries?: Array<{ id: string; event: string; detail?: string | null; createdAt: string; actorName?: string | null }>;
  exchangeLinks?: Array<{ quantity: number; status: string; exchangeOrderId?: string | null; goodsReceivedQuantity?: number; goodsReceivedAt?: string | null }>;
  preOrderAvailability?: 'AVAILABLE' | 'UNAVAILABLE' | null;
};

export type OrderStatusCounts = Record<string, number>;

export type OrdersResponse = Paginated<OrderListRow> & { statusCounts: OrderStatusCounts };

export type OrderDetail = Omit<
  OrderListRow,
  | 'lines'
  | 'statusHistory'
  | 'deliveries'
  | 'consignment'
  | 'refunds'
  | 'returnEntries'
  | 'exchangeLinks'
  | 'exchangeLinksAsNew'
  | 'paymentAssociations'
> & {
  version: number;
  orderDate?: string;
  confirmedAt?: string | null;
  dispatchedAt?: string | null;
  deliveredAt?: string | null;
  cancelledAt?: string | null;
  customerId?: string | null;
  deliveryAddress?: string | null;
  deliveryNote?: string | null;
  internalNote?: string | null;
  courierNote?: string | null;
  grossAmount?: string;
  lineDiscountTotal?: string;
  orderDiscountType?: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue?: string | null;
  orderDiscountAmount?: string;
  deliveryCharge?: string;
  amountPaid?: string;
  refundedAmount?: string;
  attentionNeededResolvedAt?: string | null;
  attentionNeededResolution?: string | null;
  cancelReason?: string | null;
  originalOrder?: { id: string; code: string } | null;
  exchangeOrders?: Array<{ id: string; code: string; internalStatus: string; customerCollectable: string }>;
  lines: OrderLine[];
  statusHistory: Array<{
    id: string;
    fromStatus?: string | null;
    toStatus: string;
    scope?: string;
    orderLineId?: string | null;
    quantity?: number;
    reason?: string | null;
    note?: string | null;
    actorName?: string | null;
    createdAt: string;
    isSystem?: boolean;
  }>;
  deliveries: Array<{ id: string; event: string; detail?: string | null; actorName?: string | null; createdAt: string; isSystem?: boolean }>;
  consignment: {
    id: string;
    provider: string;
    consignmentId?: string | null;
    trackingCode?: string | null;
    trackingUrl?: string | null;
    status: string;
    codAmount?: string | null;
    note?: string | null;
    submittedAt?: string | null;
    cancelledAt?: string | null;
  } | null;
  refunds: Array<{
    id: string;
    code?: string;
    amount: string;
    method: string;
    reasonKind?: string;
    refundDate?: string | null;
    actorName?: string | null;
    note?: string | null;
    createdAt?: string;
  }>;
  returnEntries: Array<{
    id: string;
    code?: string;
    quantity: number;
    reasonKind?: string;
    status: string;
    note?: string | null;
    createdAt: string;
  }>;
  exchangeLinks: Array<{ id: string; quantity: number; status: string; exchangeOrderId?: string | null; originalLineId?: string | null }>;
  exchangeLinksAsNew: Array<{ id: string; quantity: number; status: string; goodsReceivedAt?: string | null }>;
  paymentAssociations: Array<{
    id: string;
    amount: string;
    allocatedDeduction?: string;
    matchedBy?: string | null;
    createdAt: string;
    courierPayment: { id: string; paymentId: string; paidAt?: string | null; amount: string; status: string };
  }>;
  activityLogs: Array<{
    id: string;
    module: string;
    action: string;
    entityType?: string;
    entityRef?: string | null;
    reason?: string | null;
    beforeData?: unknown;
    afterData?: unknown;
    actorName?: string | null;
    isSystem?: boolean;
    createdAt: string;
  }>;
};

export type StockShortage = {
  stockItemId: string;
  sku?: string;
  requested: number;
  available: number;
  short?: number;
  [key: string]: unknown;
};

/* --------------------------------------------------- returns & exchanges */

export type ReturnEntry = {
  id: string;
  code?: string;
  orderLineId?: string | null;
  quantity: number;
  reasonKind?: string | null;
  status: string;
  receivedQuantity?: number;
  receivedAt?: string | null;
  inspectedAt?: string | null;
  restockedQuantity?: number;
  note?: string | null;
  createdAt: string;
  actorName?: string | null;
  receipts?: Array<{
    id: string;
    storeId?: string;
    quantity: number;
    disposition: string;
    note?: string | null;
    receivedAt?: string | null;
    receivedByName?: string | null;
  }>;
};

export type ExchangeLink = {
  id: string;
  quantity: number;
  status: string;
  originalLineId?: string | null;
  exchangeOrderId?: string | null;
  goodsReceivedQuantity?: number;
  goodsRestockedQuantity?: number;
  goodsDamagedQuantity?: number;
  goodsReceivedAt?: string | null;
  actorName?: string | null;
  originalLine?: { productTitle: string; variantLabel?: string | null; sku: string; position?: number; status?: string };
  exchangeOrder?: { id: string; code: string; internalStatus: string; customerCollectable: string; orderDate?: string };
  goodsReceipts?: Array<{ id: string; storeId?: string; quantity: number; disposition: string; receivedAt?: string | null; receivedByName?: string | null }>;
};

/** Read model behind the order detail's Returns & exchanges tab. */
export type ReturnsContext = {
  order: {
    id: string;
    code: string;
    storeId: string;
    internalStatus: InternalStatus;
    customerName: string;
    customerCollectable: string;
    collectedAmount?: string | null;
    amountPaid?: string | null;
    refundedAmount?: string;
    channel?: OrderChannel;
    lines: OrderLine[];
    returnEntries: ReturnEntry[];
    refunds: Array<{ id: string; code?: string; amount: string; method: string; reasonKind?: string; isOverride?: boolean; refundDate?: string | null; note?: string | null; actorName?: string | null }>;
    exchangeLinks: ExchangeLink[];
    exchangeLinksAsNew?: ExchangeLink[];
    exchangeOrders?: Array<{ id: string; code: string; internalStatus: string; customerCollectable: string; orderDate?: string }>;
    originalOrder?: { id: string; code: string; internalStatus?: string } | null;
    [key: string]: unknown;
  };
  /** Order lines with a `returnable` quantity attached. */
  lines: Array<OrderLine & { returnable: number }>;
  refundable: string;
  paid: string;
  /** Count of return entries still awaiting receipt/disposition. */
  openReturns: number;
  /** Count of units pending inspection. */
  pendingInspection: number;
  canStartReturn: boolean;
  canRefund: boolean;
  canExchange: boolean;
};

export type ReturnRow = {
  id: string;
  code: string;
  quantity: number;
  receivedQuantity?: number;
  restockedQuantity?: number;
  damagedQuantity?: number;
  reasonKind?: string | null;
  status: string;
  receivedAt?: string | null;
  inspectedAt?: string | null;
  createdAt: string;
  order?: { id: string; code: string; customerName?: string | null };
  orderLine?: { productTitle?: string | null; variantLabel?: string | null; sku?: string | null };
  storeName?: string;
  customerName?: string;
  [key: string]: unknown;
};

/** Eligibility-checked draft returned by `orders/exchange-draft` (null when ineligible). */
export type ExchangeDraft = {
  originalOrder: { id: string; code: string };
  storeId: string;
  channel: OrderChannel;
  customer: { id?: string | null; name: string; phone: string; altPhone?: string; address: string; district: string; upazila?: string; note?: string };
  selections: Array<{ orderLineId: string; quantity: number; productTitle: string; variantLabel?: string | null; sku: string }>;
};

/* -------------------------------------------------------------- payments */

export type CourierPaymentRow = {
  id: string;
  provider: string;
  paymentId: string;
  status: string;
  method?: string | null;
  dueBills?: number;
  paidBills?: number;
  verificationError?: string | null;
  paidAt?: string | null;
  amount: string;
  deliveryCharge?: string | null;
  codCharge?: string | null;
  otherCharge?: string | null;
  returnCharge?: string | null;
  allocatedDeductions?: string | null;
  unallocatedAmount?: string | null;
  isVerified: boolean;
  createdAt: string;
  _count?: { associations?: number; unmatchedRecords?: number };
  unmatchedRecords?: Array<{ id: string }>;
  associations?: Array<{
    amount: string;
    allocatedDeduction?: string | null;
    order: { code: string; customerCollectable: string; settlementStatus: string; courierStatus: string };
  }>;
  [key: string]: unknown;
};

export type PaymentListResponse = {
  rows: CourierPaymentRow[];
  total: number;
  page: number;
  pageSize: number;
  totals?: { amount?: string; unallocatedAmount?: string; returnCharge?: string };
  providers: string[];
  quickCounts: Record<string, number>;
};

export type CourierPaymentDetail = {
  id: string;
  provider: string;
  paymentId: string;
  status: string;
  method?: string | null;
  dueBills?: number;
  paidBills?: number;
  verificationError?: string | null;
  paidAt?: string | null;
  amount: string;
  deliveryCharge?: string | null;
  codCharge?: string | null;
  otherCharge?: string | null;
  returnCharge?: string | null;
  allocatedDeductions?: string | null;
  unallocatedAmount?: string | null;
  isVerified: boolean;
  createdAt: string;
  associations?: Array<{
    id: string;
    amount: string;
    allocatedDeduction?: string | null;
    matchedBy?: string | null;
    allocationNote?: string | null;
    actorName?: string | null;
    createdAt: string;
    order: {
      id: string;
      code: string;
      customerName: string;
      customerCollectable: string;
      collectedAmount?: string | null;
      courierStatus: string;
      settlementStatus: string;
      consignment?: { consignmentId?: string | null; trackingCode?: string | null } | null;
    };
  }>;
  unmatchedRecords?: Array<{
    id: string;
    reference: string;
    collectedAmount?: string | null;
    deliveryCharge?: string | null;
    codCharge?: string | null;
    otherCharge?: string | null;
  }>;
  replaced?: Array<{
    id: string;
    replacedAt?: string | null;
    replacedReason?: string | null;
    actorName?: string | null;
    order: { id: string; code: string };
  }>;
  [key: string]: unknown;
};

export type PaymentsResponse = Paginated<CourierPaymentRow> & {
  providers: string[];
  quickCounts: Record<string, number>;
  totals?: Record<string, string | number>;
};

export type PaymentDetail = CourierPaymentRow & {
  associations?: Array<{
    id: string;
    amount: string;
    allocatedDeduction?: string;
    matchedBy?: string | null;
    createdAt: string;
    order?: { id: string; code: string; customerName?: string; internalStatus?: string } | null;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
};

export type MatchableOrder = {
  id: string;
  code: string;
  customerName: string;
  internalStatus: string;
  collectable?: string;
  customerCollectable?: string;
  matchedAmount?: string;
  openAmount?: string;
  balance?: string;
  [key: string]: unknown;
};

/* --------------------------------------------------------------- reports */

export type ReportDefinition = {
  slug: string;
  title: string;
  description?: string;
  category?: string;
  needsProfit?: boolean;
  columns?: Array<{ key: string; label: string; type?: string }>;
  [key: string]: unknown;
};

export type ReportCatalogue = {
  reports: ReportDefinition[];
  categories: Array<{ id?: string; slug?: string; name: string; [key: string]: unknown }>;
  rangePresets: Array<{ id: string; label: string; days?: number; [key: string]: unknown }>;
};

export type ReportRunResult = {
  report?: ReportDefinition;
  slug?: string;
  title?: string;
  headline?: Array<{ key: string; label: string; value: string; type?: string }>;
  table?: {
    columns: Array<{ key: string; label: string; type?: string; align?: string }>;
    rows: Array<Record<string, string | number | null>>;
    totals?: Record<string, string | number | null>;
  };
  filters?: Record<string, unknown>;
  range?: { from: string; to: string };
  [key: string]: unknown;
};

export type ReportOptions = {
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  suppliers: Array<{ id: string; name: string }>;
  stores: StoreInfo[];
  couriers: string[];
  reports: ReportDefinition[];
  reportCategories: ReportCatalogue['categories'];
  rangePresets: ReportCatalogue['rangePresets'];
  orderStatuses: Record<string, string>;
  stockStatuses: string[];
  paymentStatuses: string[];
};

export type ExportJob = {
  id: string;
  token?: string;
  report?: string;
  slug?: string;
  format?: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  fileName?: string | null;
  [key: string]: unknown;
};

export type OrderProfitDetail = {
  order: { id: string; code: string; internalStatus: string; createdAt: string; [key: string]: unknown };
  lines: Array<Record<string, unknown>>;
  totals: Record<string, string | number>;
  refunds?: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

/* ---------------------------------------------------------- administration */

export type AdminUsersResponse = {
  users: Array<{
    id: string;
    name: string;
    email: string;
    username?: string | null;
    phone?: string | null;
    isActive: boolean;
    mustChangePassword?: boolean;
    role?: { id: string; name: string } | null;
    roleId?: string;
    stores?: Array<{ id: string; name: string }>;
    storeIds?: string[];
    primaryStoreId?: string | null;
    lastLoginAt?: string | null;
    [key: string]: unknown;
  }>;
  roles: RoleRecord[];
  stores: StoreInfo[];
};

export type RoleRecord = {
  id: string;
  name: string;
  description?: string | null;
  isAdministrator?: boolean;
  version?: number;
  permissions: string[];
  userCount?: number;
  [key: string]: unknown;
};

export type EmployeesResponse = {
  employees: Array<{
    id: string;
    name: string;
    phone?: string | null;
    designation?: string | null;
    isActive: boolean;
    [key: string]: unknown;
  }>;
  users: AdminUsersResponse['users'];
};

/* -------------------------------------------------------------- settings */

export type GeneralSettings = {
  businessName?: string;
  address?: string;
  phone?: string;
  email?: string;
  logoUrl?: string;
  dateFormat?: string;
  timeFormat?: string;
  numberFormat?: string;
  lowStockThreshold?: number;
  orderAttentionHours?: number;
  defaultDeliveryCharge?: string;
  [key: string]: unknown;
};

export type CatalogueSettings = {
  categories: Array<{ id: string; name: string; parentId?: string | null; isActive: boolean; productCount?: number }>;
  brands: Array<{ id: string; name: string; isActive: boolean; productCount?: number }>;
  attributes: Array<{ id: string; name: string; isActive: boolean; values: Array<{ id: string; value: string; isActive: boolean }> }>;
  [key: string]: unknown;
};

export type CourierSettings = {
  settings: Array<{
    id?: string;
    provider: string;
    isActive: boolean;
    isDefault?: boolean;
    hasApiKey?: boolean;
    masked?: Record<string, string | null>;
    baseUrl?: string | null;
    webhookUrl?: string | null;
    [key: string]: unknown;
  }>;
  events: Array<{
    id: string;
    provider?: string;
    event?: string;
    status?: string;
    message?: string | null;
    createdAt: string;
    [key: string]: unknown;
  }>;
  demoParcels: Array<{ id: string; code?: string; [key: string]: unknown }>;
};

/* --------------------------------------------------------- notifications */

export type NotificationRow = {
  id: string;
  storeId?: string | null;
  orderId?: string | null;
  severity: string;
  title: string;
  body?: string | null;
  link?: string | null;
  code?: string | null;
  requiredPermission?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  isRead: boolean;
  readAt?: string | null;
  isResolved: boolean;
  createdAt: string;
  [key: string]: unknown;
};

/* -------------------------------------------------------------- activity */

export type ActivityRow = {
  id: string;
  actorName?: string | null;
  isSystem?: boolean;
  module: string;
  action: string;
  entityType?: string;
  entityId?: string;
  entityRef?: string | null;
  reason?: string | null;
  beforeData?: unknown;
  afterData?: unknown;
  createdAt: string;
};

export type ActivityResponse = Paginated<ActivityRow>;
