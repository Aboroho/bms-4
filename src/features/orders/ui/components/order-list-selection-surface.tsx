'use client';

import * as React from 'react';
import type { OrderStatus } from '@prisma/client';
import { OrderBulkBar } from '@/features/orders/ui/components/order-bulk-bar';
import { OrderCardGrid, type OrderCardGridItem } from '@/features/orders/ui/components/order-card-grid';

/**
 * Owns the order list's bulk selection as shared React state.
 *
 * Previously the bulk bar discovered the card checkboxes through DOM queries
 * and attached native change listeners to them; the responsive card variants
 * are swapped after mount, which detached those listeners and silently broke
 * selection. Here the card checkboxes are controlled inputs and the bar reads
 * exactly the same state, so every path (per-card toggles, select-all, clear,
 * post-action clearing, and responsive re-rendering) updates one store.
 *
 * The existing page-selection design is preserved: selection belongs to the
 * currently displayed list of orders and resets when that list changes
 * (filters, pagination, refresh).
 */
export function OrderListSelectionSurface({
  orderIds,
  currentStatuses,
  orderCodes,
  demoCourierActive,
  canBookCourier,
  canChangeStatus,
  canOverride,
  allowedTargets,
  activeStatusLabel,
  sendAll,
  printAll,
  items,
  gridLabel,
}: {
  orderIds: string[];
  currentStatuses: Record<string, OrderStatus>;
  orderCodes: Record<string, string>;
  demoCourierActive: boolean;
  canBookCourier: boolean;
  canChangeStatus: boolean;
  canOverride: boolean;
  allowedTargets: OrderStatus[];
  activeStatusLabel: string;
  /** Confirmed-filter sweep rendered alongside the other bulk actions. */
  sendAll?: React.ReactNode;
  /** Print-all sweep for the Ready-to-dispatch filter; independent of selection. */
  printAll?: React.ReactNode;
  items: OrderCardGridItem[];
  gridLabel?: string;
}) {
  const [selected, setSelected] = React.useState<string[]>([]);
  const idSignature = orderIds.join('|');

  React.useEffect(() => {
    // Page-level selection: a new list of selectable orders starts unselected.
    setSelected([]);
  }, [idSignature]);

  const toggleSelect = React.useCallback((id: string, checked: boolean) => {
    setSelected((current) =>
      checked
        ? (current.includes(id) ? current : [...current, id])
        : current.filter((entry) => entry !== id),
    );
  }, []);

  const showBulkBar = (canBookCourier || canChangeStatus) && orderIds.length > 0;

  return (
    <>
      {showBulkBar || printAll ? (
        <div className="rounded-xl border bg-card px-3 py-3 shadow-sm shadow-foreground/[0.025]">
          {showBulkBar ? (
            <OrderBulkBar
              orderIds={orderIds}
              currentStatuses={currentStatuses}
              orderCodes={orderCodes}
              demoCourierActive={demoCourierActive}
              canBookCourier={canBookCourier}
              canChangeStatus={canChangeStatus}
              canOverride={canOverride}
              allowedTargets={allowedTargets}
              activeStatusLabel={activeStatusLabel}
              sendAll={sendAll}
              selected={selected}
              onSelectedChange={setSelected}
            />
          ) : null}
          {printAll ? (
            <div className={showBulkBar ? 'mt-3 border-t border-border/70 pt-3' : ''}>{printAll}</div>
          ) : null}
        </div>
      ) : null}
      {items.length > 0 ? (
        <OrderCardGrid label={gridLabel} items={items} selectedIds={selected} onToggleSelect={toggleSelect} />
      ) : null}
    </>
  );
}
