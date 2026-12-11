import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { OrderForm, type OrderFormInitial } from '@/features/orders/components/order-form';
import { getOrderDetail } from '@/features/orders/service';
import { purchasePickerFilters } from '@/features/purchases/picker';
import { getAvailability } from '@/features/inventory/service';
import { dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';

export const metadata: Metadata = { title: 'Edit order' };

/** Statuses a colleague with the create permission may still change. */
const STAFF_EDITABLE = ['PENDING', 'CONFIRMED'];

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

  // Pending and Confirmed orders stay editable for anyone who can take an order.
  // Everything past that point moves stock and money, so it is an administrator
  // decision. The action re-checks all of this on save; the page only decides
  // whether showing the form is sensible, and answers "not found" rather than an
  // error page when it is not.
  const staffMayEdit = user.permissions.has('orders.create') && STAFF_EDITABLE.includes(order.internalStatus);
  if (!user.isAdministrator && !staffMayEdit) notFound();

  const stores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
  const balances = await getAvailability(
    order.storeId,
    order.lines.map((line) => line.stockItemId),
  );

  const filters = await purchasePickerFilters();

  const initial: OrderFormInitial = {
    orderId: order.id,
    code: order.code,
    expectedVersion: order.version,
    orderDate: toDateInputValue(order.orderDate),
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
      available: (balances.get(line.stockItemId)?.available ?? 0) + line.quantity,
      listPrice: inputAmount(line.listPrice),
      quantity: String(line.quantity),
      unitPrice: inputAmount(line.unitPrice),
      discountType: line.discountType === 'PERCENT' ? 'PERCENT' : 'FIXED',
      discountValue: line.discountValue ? inputAmount(line.discountValue) : '',
    })),
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Edit ${order.code}`}
        description={`${order.internalStatus.replaceAll('_', ' ')} order for ${order.customerName}. Saving re-prices the lines and reconciles the store's stock reservation.`}
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: order.code, href: `/orders/${order.id}` }, { label: 'Edit' }]}
      />
      <OrderForm
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        activeStoreId={order.storeId}
        initial={initial}
        categories={filters.categories}
        brands={filters.brands}
      />
    </div>
  );
}
