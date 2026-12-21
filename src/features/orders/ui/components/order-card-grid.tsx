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
 */
export function OrderCardGrid({
  items,
  className,
  label = 'Order results',
}: {
  items: OrderCardGridItem[];
  className?: string;
  label?: string;
}) {
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const [isDesktop, setIsDesktop] = React.useState(false);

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
    <section aria-label={label} className={cn('w-full min-w-0 space-y-3', className)}>
      {items.map((item) => {
        const expanded = expandedId === item.id;
        const onToggle = () => setExpandedId((current) => current === item.id ? null : item.id);
        const props = { data: item.data, details: item.details, expanded, onToggle };

        return isDesktop
          ? <OrderListCardDesktopUI key={item.id} {...props} />
          : <OrderListCardMobileUI key={item.id} {...props} />;
      })}
    </section>
  );
}
