'use client';

import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export type OrderCardGridItem = {
  id: string;
  code: string;
  card: React.ReactNode;
  details: React.ReactNode;
};

/**
 * Responsive order cards with one lightweight, keyboard-operable disclosure.
 * The card body deliberately has no click handler: links, copy controls,
 * checkboxes, and status actions keep their own independent behavior.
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

  return (
    <section aria-label={label} className={cn('grid min-w-0 gap-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5', className)}>
      {items.map((item) => (
        <ExpandableOrderCard
          key={item.id}
          item={item}
          expanded={expandedId === item.id}
          onToggle={() => setExpandedId((current) => current === item.id ? null : item.id)}
        />
      ))}
    </section>
  );
}

function ExpandableOrderCard({
  item,
  expanded,
  onToggle,
}: {
  item: OrderCardGridItem;
  expanded: boolean;
  onToggle: () => void;
}) {
  const panelId = React.useId();
  const toggleId = React.useId();

  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm shadow-foreground/[0.025] transition-shadow hover:shadow-md">
      <div className="min-w-0 flex-1">{item.card}</div>
      <button
        data-order-card-disclosure
        id={toggleId}
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${item.code}`}
        className="flex min-h-10 w-full items-center justify-between gap-2 border-t border-border/70 bg-muted/25 px-3 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-primary/[0.04] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span>{expanded ? 'Hide order details' : 'Order details'}</span>
        <ChevronDown className={cn('size-4 shrink-0 transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
      </button>
      {expanded ? (
        <div
          id={panelId}
          role="region"
          aria-labelledby={toggleId}
          className="min-w-0 border-t border-border/70 bg-muted/10 p-3"
        >
          {item.details}
        </div>
      ) : null}
    </article>
  );
}
