'use client';

import * as React from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { ProductCard } from './product-card';
import type { ProductGridCard, ProductStatusTab } from '@/features/catalogue/domain/product-grid';

/**
 * The Product List: a responsive ecommerce-style card grid with three status
 * tabs, replacing the old product table entirely.
 *
 * The three tabs are separate statuses — Active, Inactive and Archived — each
 * with its own count. The active tab is carried in the `status` search
 * parameter, so search, category, brand and page all keep working *within* the
 * selected tab: switching a tab preserves every other filter and resets the
 * page, and changing a filter preserves the tab. Nothing on this list is a
 * table and nothing expands.
 */

export function ProductStatusTabs({
  active,
  counts,
  hrefs,
}: {
  active: ProductStatusTab;
  counts: Record<ProductStatusTab, number>;
  /**
   * The pre-built href for each tab. These arrive as plain data, never as a
   * function: this is a Client Component, and the App Router cannot serialize
   * a function across the server/client boundary. The Server Component page
   * builds them, preserving every other current filter.
   */
  hrefs: Record<ProductStatusTab, string>;
}) {
  const tabs: Array<{ id: ProductStatusTab; label: string }> = [
    { id: 'ACTIVE', label: 'Active' },
    { id: 'INACTIVE', label: 'Inactive' },
    { id: 'ARCHIVED', label: 'Archived' },
  ];
  return (
    <div className="border-b">
      <nav className="-mb-px flex gap-1 overflow-x-auto" aria-label="Product status">
        {tabs.map((tab) => {
          const isActive = tab.id === active;
          return (
            <Link
              key={tab.id}
              href={hrefs[tab.id]}
              // The status tab is view state of the list: replace the current
              // history entry instead of pushing one, and keep the scroll
              // position rather than jumping to the top of the page.
              replace
              scroll={false}
              aria-current={isActive ? 'page' : undefined}
              data-status-tab={tab.id}
              className={cn(
                'flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground',
              )}
            >
              {tab.label}
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
                  isActive ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
                )}
              >
                {counts[tab.id]}
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/**
 * The responsive grid itself: exactly two cards per row on a phone, growing
 * through the breakpoints to five per row on desktop. Cards stay compact at
 * phone widths (two-up ecommerce density) without the title or SKU ever
 * overflowing its column.
 */
export function ProductGrid({
  rows,
  userId,
  canCreate,
  canEdit,
  canArchive,
  canRestore,
  emptyTitle,
  emptyDescription,
  emptyAction,
}: {
  rows: ProductGridCard[];
  userId: string;
  canCreate: boolean;
  /** May open the product edit form (same rule the detail page uses). */
  canEdit: boolean;
  canArchive: boolean;
  canRestore: boolean;
  emptyTitle: string;
  emptyDescription: string;
  emptyAction?: React.ReactNode;
}) {
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border bg-card px-6 py-14 text-center">
        <p className="text-sm font-semibold">{emptyTitle}</p>
        <p className="max-w-md text-sm text-muted-foreground">{emptyDescription}</p>
        {emptyAction}
      </div>
    );
  }
  return (
    <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-testid="product-grid">
      {rows.map((product) => (
        <ProductCard
          key={product.id}
          product={product}
          userId={userId}
          canCreate={canCreate}
          canEdit={canEdit}
          canArchive={canArchive}
          canRestore={canRestore}
        />
      ))}
    </ul>
  );
}
