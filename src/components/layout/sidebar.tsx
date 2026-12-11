'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Package2, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';
import { NavIcon } from '@/components/layout/nav-icon';
import type { NavGroup } from '@/features/auth/navigation';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { initials } from '@/lib/utils';

export function SidebarNav({
  groups,
  collapsed,
  onNavigate,
  businessName,
  user,
  storeSwitcher,
}: {
  groups: NavGroup[];
  collapsed: boolean;
  onNavigate?: () => void;
  businessName: string;
  /** Who is signed in, so the sidebar can offer the way to their profile. */
  user?: { name: string; roleName: string };
  /**
   * Store switch, shown only in the mobile drawer.
   *
   * The top bar has a store Select, but it is `hidden sm:flex` — so on a phone
   * the only way to change store disappeared entirely, and a staff member
   * covering two shops could not reach the second one at all. Passing it in
   * keeps this component free of the store-transition logic.
   */
  storeSwitcher?: React.ReactNode;
}) {
  const pathname = usePathname();

  /**
   * Longest-match-wins highlighting.
   *
   * The naive rule ("path is under this href") lights up two items at once
   * whenever one route is nested inside another — /orders and /orders/new,
   * /products and /products/new, /inventory and /inventory/adjustments. Only the
   * most specific match is the current section, so that is the only one marked.
   */
  const activeHref = React.useMemo(() => {
    const matches = groups
      .flatMap((group) => group.items)
      .filter((item) => (item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`)))
      .map((item) => item.href)
      .sort((a, b) => b.length - a.length);
    return matches[0] ?? null;
  }, [groups, pathname]);

  const isActive = (href: string) => href === activeHref;

  return (
    <nav aria-label="Main navigation" className="flex h-full flex-col">
      <div className={cn('flex h-14 items-center gap-2 border-b px-4', collapsed && 'justify-center px-2')}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Package2 className="size-4" aria-hidden />
        </span>
        {!collapsed ? <span className="min-w-0 break-words text-sm font-semibold">{businessName}</span> : null}
      </div>
      <div className="scrollbar-thin flex-1 space-y-4 overflow-y-auto px-2 py-4">
        {storeSwitcher && !collapsed ? <div className="px-1">{storeSwitcher}</div> : null}
        {groups.map((group) => (
          <div key={group.label}>
            {!collapsed ? <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{group.label}</p> : null}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active = isActive(item.href);
                const link = (
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    data-touch-target="true"
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex min-h-9 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm font-medium transition-colors',
                      'focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
                      active ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
                      collapsed && 'justify-center px-0',
                    )}
                  >
                    <NavIcon name={item.icon} />
                    {!collapsed ? <span className="min-w-0 break-words">{item.label}</span> : null}
                  </Link>
                );
                if (collapsed) {
                  return (
                    <li key={item.href}>
                      <Tooltip>
                        <TooltipTrigger asChild>{link}</TooltipTrigger>
                        <TooltipContent side="right">{item.label}</TooltipContent>
                      </Tooltip>
                    </li>
                  );
                }
                return <li key={item.href}>{link}</li>;
              })}
            </ul>
          </div>
        ))}
      </div>

      {/*
        Profile lives at the foot of the sidebar as well as in the user menu.
        The menu only names the account on wider screens, so on a phone this was
        the one place that reliably told a signed-in person who they are — and
        the only way to reach /profile at all without opening a dropdown.
      */}
      {user ? (
        <div className={cn('border-t p-2', collapsed && 'px-1')}>
          <Link
            href="/profile"
            onClick={onNavigate}
            aria-current={pathname === '/profile' ? 'page' : undefined}
            title={collapsed ? `${user.name} — profile` : undefined}
            className={cn(
              'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors',
              pathname === '/profile'
                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
              collapsed && 'justify-center px-0',
            )}
          >
            <Avatar className="size-7 shrink-0">
              <AvatarFallback className="bg-primary/15 text-[11px] font-semibold text-primary">{initials(user.name)}</AvatarFallback>
            </Avatar>
            {!collapsed ? (
              <span className="min-w-0 flex-1">
                <span className="block break-words text-xs font-medium leading-tight">{user.name}</span>
                <span className="block break-words text-[10px] leading-tight text-muted-foreground">{user.roleName}</span>
              </span>
            ) : null}
            {!collapsed ? <UserRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : null}
          </Link>
        </div>
      ) : null}
    </nav>
  );
}
