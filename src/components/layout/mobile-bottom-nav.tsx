'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { NavIcon } from '@/components/layout/nav-icon';
import type { NavGroup, NavItem } from '@/features/auth/navigation';

const PRIMARY_HREFS = ['/overview', '/orders', '/products', '/inventory', '/purchases'];

function isActive(pathname: string, href: string, exact?: boolean) {
  return exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

export function MobileBottomNav({
  groups,
  onMorePress,
  moreActive,
}: {
  groups: NavGroup[];
  onMorePress: () => void;
  /** When the "More" drawer is open, show it as active. */
  moreActive?: boolean;
}) {
  const pathname = usePathname();
  const items = React.useMemo(() => groups.flatMap((g) => g.items), [groups]);

  const primary = React.useMemo(() => {
    const picked: NavItem[] = [];
    for (const href of PRIMARY_HREFS) {
      const found = items.find((item) => item.href === href);
      if (found) picked.push(found);
      if (picked.length >= 4) break;
    }
    // Fallback: if none of the preferred items exist, show the first 4 available.
    if (picked.length === 0) {
      picked.push(...items.slice(0, 4));
    }
    return picked;
  }, [items]);

  const primaryHrefs = React.useMemo(() => new Set(primary.map((item) => item.href)), [primary]);

  // Longest-match wins across all items, same rule as the sidebar.
  const activeHref = React.useMemo(() => {
    const matches = items
      .filter((item) => isActive(pathname, item.href, item.exact))
      .map((item) => item.href)
      .sort((a, b) => b.length - a.length);
    return matches[0] ?? null;
  }, [items, pathname]);

  // For the bottom nav, highlight the primary tab whose section owns the current
  // path (e.g. /orders/new highlights Orders, /inventory/adjustments highlights
  // Inventory). Secondary sections fall back to "More".
  const activePrimaryHref = React.useMemo(() => {
    if (activeHref && primaryHrefs.has(activeHref)) return activeHref;
    const prefixMatch = primary
      .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
      .sort((a, b) => b.href.length - a.href.length)[0];
    return prefixMatch?.href ?? null;
  }, [activeHref, primaryHrefs, primary, pathname]);

  const moreIsCurrent = moreActive || (!activePrimaryHref && pathname !== '/');

  return (
    <nav
      aria-label="Primary mobile navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85 md:hidden"
    >
      <div className="mx-auto flex h-[calc(4rem+env(safe-area-inset-bottom))] max-w-lg items-start justify-around px-1 pb-[env(safe-area-inset-bottom)] pt-1.5">
        {primary.map((item) => {
          const active = activePrimaryHref === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              data-touch-target="true"
              className={cn(
                'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[11px] font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                active ? 'text-primary' : 'text-muted-foreground active:text-foreground',
              )}
            >
              <span
                className={cn(
                  'flex h-8 w-12 items-center justify-center rounded-full transition-colors',
                  active ? 'bg-primary/12 text-primary' : 'text-muted-foreground',
                )}
              >
                <NavIcon name={item.icon} className="size-5" />
              </span>
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={onMorePress}
          aria-label="Open menu"
          aria-expanded={moreActive}
          aria-current={moreIsCurrent ? 'page' : undefined}
          data-touch-target="true"
          className={cn(
            'flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[11px] font-medium transition-colors',
            'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            moreIsCurrent ? 'text-primary' : 'text-muted-foreground active:text-foreground',
          )}
        >
          <span
            className={cn(
              'flex h-8 w-12 items-center justify-center rounded-full transition-colors',
              moreIsCurrent ? 'bg-primary/12 text-primary' : 'text-muted-foreground',
            )}
          >
            <MoreHorizontal className="size-5" aria-hidden />
          </span>
          <span className="max-w-full truncate">More</span>
        </button>
      </div>
    </nav>
  );
}
