import { z } from 'zod';
import type { OrderDraftLine } from '@/features/orders/ui/components/order-line-table';
import type { StoreDeliveryConfig } from '@/features/store-delivery/shared';
import type { CustomerMatch } from '@/features/customers/server';
import { can } from '@/lib/auth/authorize';
import type { OrderChannel } from '@/features/orders/domain/channels';

/**
 * A customer resolved SERVER-SIDE for a brand-new order (the "Create order"
 * action on the customer page arrives as `/orders/new?customerId=<id>`).
 *
 * It is deliberately a separate prop from `initial`: `initial` activates edit
 * mode (existing order lines, expectedVersion, restricted edits), which a
 * customer-prefilled new order must never do. Only an opaque id travels in the
 * URL — no customer PII.
 */
export type CustomerPrefill = CustomerMatch;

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
  /**
   * Channels the current user may create through, per store, resolved on the
   * server from the channel capabilities (`orders.create.<channel>`). Only the
   * create page passes this; when absent the form keeps its legacy channel
   * list (edit mode and tests). The server re-checks the same mapping at
   * submit time — this prop only decides what the form honestly offers.
   */
  authorizedChannelsByStore?: Record<string, OrderChannel[]>;
  /** Restricted lifecycle edits must carry an audit reason. */
  requiresEditReason?: boolean;
  /** Delivery rules of every store the user can sell from, for the auto-calculation. */
  deliveryRateCards?: StoreDeliveryConfig[];
  /** Only holders of orders.edit_price may replace the calculated amount. */
  canOverrideDeliveryCharge?: boolean;
  /** New orders only: resolved server-side from `?customerId=` (see CustomerPrefill). */
  customerPrefill?: CustomerPrefill;
  /**
   * True when the form was entered through the staff-cart checkout
   * (`/orders/new?fromCart=1`): the cart items are imported once on mount.
   */
  importCartOnMount?: boolean;
  /**
   * Changes on every cart-drawer checkout (`?fromCart=1&cartImport=<nonce>`).
   * The form imports when the nonce changes to a new value — including when
   * staff check out from the drawer while ALREADY on this page, where a plain
   * same-path navigation must still import. Absent means the mount-time
   * `importCartOnMount` behaviour above.
   */
  cartImportNonce?: string | null;
};

