import { z } from 'zod';
import type { OrderDraftLine } from '@/features/orders/ui/components/order-line-table';
import type { StoreDeliveryConfig } from '@/features/store-delivery/shared';
import { can } from '@/lib/auth/authorize';

export const formSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE']),
  orderDate: z.string().min(1),
  holdUntil: z.string(),
  deliveryCharge: z.string(),
  orderDiscountType: z.enum(['FIXED', 'PERCENT']),
  orderDiscountValue: z.string(),
  amountPaid: z.string(),
  internalNote: z.string(),
  courierNote: z.string(),
});
export type FormValues = z.infer<typeof formSchema>;

export const CHANNELS = [
  { value: 'FACEBOOK', label: 'Facebook' },
  { value: 'IN_STORE', label: 'In store' },
  { value: 'OTHER', label: 'Other' },
  { value: 'WEBSITE', label: 'Website' },
] as const;

export type ExchangeContext = {
  originalOrderId: string;
  originalOrderCode: string;
  selections: Array<{ orderLineId: string; quantity: number }>;
  /** The selected original quantities, shown read-only for reference. */
  items: Array<{
    productTitle: string;
    variantLabel: string | null;
    sku: string;
    quantity: number;
  }>;
  customer: {
    id: string | null;
    name: string;
    phone: string;
    altPhone: string;
    address: string;
    district: string;
    upazila: string;
    note: string;
  };
  channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER' | 'WEBSITE';
  storeId: string;
};

export type OrderFormInitial = {
  orderId: string;
  code: string;
  expectedVersion: number;
  orderDate: string;
  holdUntil: string;
  channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER' | 'WEBSITE';
  deliveryCharge: string;
  orderDiscountType: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue: string;
  internalNote: string;
  courierNote: string;
  customer: {
    id: string | null;
    name: string;
    phone: string;
    altPhone: string;
    address: string;
    district: string;
    upazila: string;
    note: string;
  };
  lines: OrderDraftLine[];
};


/** Full prop contract of the order form (shared by the component and its state hook). */
export type OrderFormProps = {
  stores: Array<{ id: string; name: string }>;
  activeStoreId: string;
  /** Present when editing an existing order instead of creating one. */
  initial?: OrderFormInitial;
  /** Spec 10.2: creating the replacement order for an exchange. */
  exchange?: ExchangeContext;
  categories?: Array<{ id: string; name: string }>;
  brands?: Array<{ id: string; name: string }>;
  /** Shows the in-store "Create & Print Invoice" action when permitted. */
  canPrintInvoice?: boolean;
  /** Restricted lifecycle edits must carry an audit reason. */
  requiresEditReason?: boolean;
  /** Delivery rules of every store the user can sell from, for the auto-calculation. */
  deliveryRateCards?: StoreDeliveryConfig[];
  /** Only holders of orders.edit_price may replace the calculated amount. */
  canOverrideDeliveryCharge?: boolean;
};

