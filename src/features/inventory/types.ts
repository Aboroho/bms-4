export type StockBucketName = 'SELLABLE' | 'DAMAGED' | 'PENDING_INSPECTION';

export type MovementTypeName =
  | 'PURCHASE_RECEIPT'
  | 'SALE'
  | 'SALE_RETURN'
  | 'RETURN_RECEIPT'
  | 'INSPECTION_RESTOCK'
  | 'INSPECTION_DAMAGE'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'DAMAGE_WRITE_OFF'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'RESERVATION'
  | 'RESERVATION_RELEASE'
  | 'EXCHANGE_OUT'
  | 'EXCHANGE_GOODS_RECEIVED'
  | 'DELIVERY_REVERSAL';

/** A single ledger entry request. `quantity` is signed. */
export type StockMovementInput = {
  stockItemId: string;
  storeId: string;
  bucket: StockBucketName;
  /** Signed change. For RESERVATION / RESERVATION_RELEASE this is the change in `reserved`. */
  quantity: number;
  type: MovementTypeName;
  referenceType?: string | null;
  referenceId?: string | null;
  referenceNumber?: string | null;
  reason?: string | null;
  note?: string | null;
  /** Administrative override: allows a negative SELLABLE balance. */
  allowNegative?: boolean;
};

export type StockMutationContext = {
  actorId?: string | null;
  actorName?: string | null;
  /** Label used in error messages, e.g. the order number. */
  referenceLabel?: string;
};

export type StockItemSnapshot = {
  id: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  productId: string;
};
