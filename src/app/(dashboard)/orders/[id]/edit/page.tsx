import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { OrderForm, type OrderFormInitial } from '@/features/orders/ui/components//order-form';
import { assertOrderEditable, getOrderDetail } from '@/features/orders/server';
import { getAvailability } from '@/features/inventory/server';
import { listStoreDeliveryConfigs } from '@/features/store-delivery/server';
import { dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';
import { lineStatusHoldsReservation } from '@/features/orders/shared';
import { isDomainError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { requireUser, getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Edit order' };

/** Order states that use the ordinary edit permission without a restricted-edit reason. */
const STAFF_EDITABLE = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'];

/** Form inputs take a plain decimal: no currency symbol and no digit grouping. */
const inputAmount = (value: unknown) => dec(value as never).toFixed(2);

export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const context = await getStoreContext();
  const order = await getOrderDetail(id);
  // Split delivery/return lines and a live courier booking are edited only from
  // the focused, audited line editor on the order detail page.
  if (order.courierStatus !== 'NOT_BOOKED' || order.consignment || order.dispatchedAt) notFound();

  // Keep direct navigation aligned with the order action's permission checks;
  // cancelled exchange orders are rejected here as well as on save.
  try {
    await assertOrderEditable(user, id);
  } catch (error) {
    if (isDomainError(error)) notFound();
    throw error;
  }
  const requiresEditReason = !STAFF_EDITABLE.includes(order.status) || order.settlementStatus === 'SETTLED';

  const stores = context.stores.filter((store) => user.isSuperAdmin || assignedStoreIds(user).includes(store.id));
  const balances = await getAvailability(
    order.storeId,
    order.lines.map((line) => line.stockItemId),
  );

  const deliveryRateCards = await listStoreDeliveryConfigs(stores.map((store) => store.id));

  const initial: OrderFormInitial = {
    orderId: order.id,
    code: order.code,
    expectedVersion: order.version,
    orderDate: toDateInputValue(order.orderDate),
    holdUntil: toDateInputValue(order.holdUntil),
    channel: order.channel,
    deliveryCharge: inputAmount(order.deliveryCharge),
    orderDiscountType: order.orderDiscountType === 'PERCENT' ? 'PERCENT' : order.orderDiscountType === 'FIXED' ? 'FIXED' : null,
    orderDiscountValue: order.orderDiscountValue ? inputAmount(order.orderDiscountValue) : '',
    internalNote: order.internalNote ?? '',
    courierNote: order.courierNote ?? '',
    customer: {
      id: order.customerId,
      name: order.customerName ?? '',
      phone: order.customerPhone ?? '',
      altPhone: order.customerAltPhone ?? '',
      address: order.deliveryAddress ?? '',
      district: order.deliveryDistrict ?? '',
      upazila: order.deliveryUpazila ?? '',
      note: order.deliveryNote ?? '',
    },
    lines: order.lines.map((line) => ({
      key: line.id,
      stockItemId: line.stockItemId,
      sku: line.sku,
      title: line.productTitle,
      variantLabel: line.variantLabel,
      imageUrl: line.imageUrl ?? null,
      chips: [],
      // The order's own units are already held for it, so they stay selectable.
      available: (balances.get(line.stockItemId)?.available ?? 0) + (lineStatusHoldsReservation(line.status) ? line.quantity : 0),
      listPrice: inputAmount(line.listPrice),
      quantity: String(line.quantity),
      unitPrice: inputAmount(line.unitPrice),
      // A line with no persisted discount stays discount-free (null) — the
      // old mapping invented a FIXED type for it, so every edited line
      // opened with a phantom discount configuration.
      discountType: line.discountType === 'PERCENT' ? 'PERCENT' : line.discountType === 'FIXED' ? 'FIXED' : null,
      discountValue: line.discountValue ? inputAmount(line.discountValue) : '',
    })),
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Edit ${order.code}`}
        description={`${order.status.replaceAll('_', ' ')} order for ${order.customerName}. Saving re-prices the lines and reconciles the store's stock reservation.`}
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: order.code, href: `/orders/${order.id}` }, { label: 'Edit' }]}
      />
      <OrderForm
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        activeStoreId={order.storeId}
        initial={initial}
        requiresEditReason={requiresEditReason}
        deliveryRateCards={deliveryRateCards}
        canOverrideDeliveryCharge={user.isSuperAdmin || can(user, 'orders.edit_price')}
      />
    </div>
  );
}
