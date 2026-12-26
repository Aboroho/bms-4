'use client';

import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { useOrderProductPicker, type OrderProductPickerProps } from '@/features/orders/ui/hooks/use-order-product-picker';
import { OrderPickerDesktopBody, OrderPickerMobileBody } from '@/features/orders/ui/components/order-product-picker-views';

export type { PickedOrderLine } from '@/features/orders/ui/hooks/use-order-product-picker';

export function OrderProductPicker(props: OrderProductPickerProps) {
  const api = useOrderProductPicker(props);
  const {
    isMobile,
    title,
    description,
    open,
    onOpenChange,
  } = api;

  /*
   * Full screen on a phone, a large centred window on a desktop. The choice is
   * made once, from matchMedia, inside FullScreenDialog — not with `sm:` prefixes,
   * which is what used to flip this dialog into a desktop modal mid-session on a
   * phone held sideways.
   */
  return (
    <FullScreenDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      hideMobileHeader={isMobile}
      mobileHeaderOwnsClose
      className={isMobile ? 'overflow-hidden' : undefined}
    >
      {isMobile ? <OrderPickerMobileBody api={api} /> : <OrderPickerDesktopBody api={api} />}
    </FullScreenDialog>
  );
}

/**
 * Stock badge for one variant.
 *
 * "Pre-order" is a statement about THIS order: the units being asked for are more
 * than the shelf holds. It used to be a statement about the item instead — shown
 * whenever availability was zero, which lit up every product that simply had no
 * stock on that store yet, including ones the customer was only browsing. The
 * requested quantity now decides, so adding one unit to a shelf that holds three
 * says "In stock", and asking for five says "Pre-order, short by 2".
 *
 * `available === undefined` means the figure has not arrived yet. That is not the
 * same as zero, and it is never rendered as a pre-order.
 */

export { StockHint } from '@/features/orders/ui/components/order-product-picker-views';
