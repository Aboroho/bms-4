'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { OrderListCardDesktopUI } from '@/features/orders/ui/components//order-list-card-desktop-ui';
import { OrderListCardMobileUI } from '@/features/orders/ui/components//order-list-card-mobile-ui';
import type { OrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';

export type OrderCardGridItem = {
  id: string;
  data: OrderListCardData;
  details: React.ReactNode;
};

const DESKTOP_CARD_QUERY = '(min-width: 768px)';

/**
 * Owns responsive selection and the single-open-card state. The UI variants
 * receive their data, expansion state, and toggle callback as plain props.
 *
 * Bulk selection is *not* owned here: the shared selection state is passed
 * through to each card, so swapping the responsive variant re-renders the same
 * controlled checkbox instead of detaching it from a DOM listener.
 */
export function OrderCardGrid({
  items,
  className,
  label = 'Order results',
  selectedIds,
  onToggleSelect,
}: {
  items: OrderCardGridItem[];
  className?: string;
  label?: string;
  /** Ids currently selected for bulk actions, in selection order. */
  selectedIds?: string[];
  /** Reports a card checkbox change to the shared selection state. */
  onToggleSelect?: (id: string, checked: boolean) => void;
}) {
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const [isDesktop, setIsDesktop] = React.useState(false);
  const selectedSet = React.useMemo(() => new Set(selectedIds ?? []), [selectedIds]);

  React.useEffect(() => {
    // From tablet width up the card splits into two columns and earns its fourth
    // column only at `xl`; a 768 px screen cannot hold four dense columns.
    const query = window.matchMedia(DESKTOP_CARD_QUERY);
    const updateLayout = () => setIsDesktop(query.matches);
    updateLayout();
    query.addEventListener('change', updateLayout);
    return () => query.removeEventListener('change', updateLayout);
  }, []);

  return (
    <section
      aria-label={label}
      className={cn(
        // One column on narrow phones, two from wider-mobile/tablet up, and
        // up to three on desktop. Card internals use container queries (see
        // the desktop card UI) so a card never clips at any width it lands in.
        'grid w-full min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3',
        className,
      )}
    >
      {items.map((item) => {
        const expanded = expandedId === item.id;
        const onToggle = () => setExpandedId((current) => (current === item.id ? null : item.id));
        const props = {
          data: item.data,
          details: item.details,
          expanded,
          onToggle,
          selected: selectedSet.has(item.id),
          onSelectedChange: (checked: boolean) => onToggleSelect?.(item.id, checked),
        };

        return isDesktop
          ? <OrderListCardDesktopUI key={item.id} {...props} />
          : <OrderListCardMobileUI key={item.id} {...props} />;
      })}
    </section>
  );
}
