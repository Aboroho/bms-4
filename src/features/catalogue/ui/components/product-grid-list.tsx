'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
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
  makeHref,
}: {
  active: ProductStatusTab;
  counts: Record<ProductStatusTab, number>;
  /** Builds the href for a tab, preserving the current filters. */
  makeHref: (status: ProductStatusTab) => string;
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
              href={makeHref(tab.id)}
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

/** The responsive grid itself: 1 column on a phone, growing to 4 on wide screens. */
export function ProductGrid({
  rows,
  userId,
  canCreate,
  canArchive,
  canRestore,
  emptyTitle,
  emptyDescription,
  emptyAction,
}: {
  rows: ProductGridCard[];
  userId: string;
  canCreate: boolean;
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
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {rows.map((product) => (
        <ProductCard
          key={product.id}
          product={product}
          userId={userId}
          canCreate={canCreate}
          canArchive={canArchive}
          canRestore={canRestore}
        />
      ))}
    </ul>
  );
}

/** Preserves every current filter while changing one parameter. */
export function useProductHrefBuilder() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return React.useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams?.toString() ?? '');
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      return query ? `${pathname}?${query}` : pathname;
    },
    [pathname, searchParams],
  );
}
