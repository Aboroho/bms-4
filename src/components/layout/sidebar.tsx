'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BrandMark } from '@/components/layout/brand-mark';
import type { DashboardBranding } from '@/lib/branding';
import { NavIcon } from '@/components/layout/nav-icon';
import type { NavGroup } from '@/features/auth/ui/navigation';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { initials } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

export function SidebarNav({
  groups,
  collapsed,
  onNavigate,
  branding,
  user,
  storeSwitcher,
}: {
  groups: NavGroup[];
  collapsed: boolean;
  /**
   * Link-click handler (mobile drawer only). Receives the anchor click
   * event so the drawer can own the navigation hand-off (see
   * `MobileNavDrawer`): plain clicks navigate via the router while the
   * drawer releases its history sentinel silently; modified clicks keep
   * native behaviour. The desktop sidebar passes nothing.
   */
  onNavigate?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  /** The configured business identity (General settings), shared by every surface. */
  branding: DashboardBranding;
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
      <div className={cn('flex h-16 shrink-0 items-center gap-3 border-b border-sidebar-border bg-gradient-to-r from-sidebar-primary/[0.04] to-transparent px-4', collapsed && 'justify-center px-2')}>
        {collapsed ? (
          <BrandMark branding={branding} variant="compact" imgClassName="size-9" monogramClassName="size-9 text-xs" />
        ) : (
          <>
            <BrandMark branding={branding} variant="full" imgClassName="h-9 w-auto max-w-24" monogramClassName="size-9 text-xs" />
            <span className="min-w-0">
              <span className="block line-clamp-2 break-words text-[13px] font-bold leading-tight tracking-tight">{branding.name}</span>
              {branding.subtitle ? (
                <span className="mt-0.5 block truncate text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">{branding.subtitle}</span>
              ) : null}
            </span>
          </>
        )}
      </div>
      {/*
        Scroll region: `min-h-0` is load-bearing — as a flex item with the
        default min-height:auto this div refuses to shrink below its
        content, so the column overflows and overflow-y-auto never engages
        (bottom items clipped/unreachable on short screens, both in the
        drawer and the desktop sidebar). overscroll-contain keeps touch
        overscroll from chaining to the page behind; touch-action: pan-y
        keeps vertical touch pans scrolling the list natively.
      */}
      <div className="scrollbar-thin min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-2.5 py-4 [touch-action:pan-y]">
        {storeSwitcher && !collapsed ? <div className="px-1">{storeSwitcher}</div> : null}
        {groups.map((group) => (
          <div key={group.label}>
            {!collapsed ? <p className="px-2.5 pb-1.5 text-xs font-bold uppercase tracking-[0.15em] text-muted-foreground/80">{group.label}</p> : null}
            <ul className="space-y-1">
              {group.items.map((item) => {
                const active = isActive(item.href);
                const link = (
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    data-touch-target="true"
                    data-active={active || undefined}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group relative flex min-h-10 items-center gap-3 rounded-xl border border-transparent px-2.5 py-2 text-[13px] font-medium transition-[background-color,color,border-color,box-shadow]',
                      'focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
                      active
                        ? 'border-sidebar-border bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-sm before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-sidebar-primary'
                        : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
                      collapsed && 'justify-center px-0',
                    )}
                  >
                    <NavIcon name={item.icon} className={cn('size-4 shrink-0 transition-colors', active ? 'text-sidebar-primary' : 'text-sidebar-foreground/55 group-hover:text-sidebar-foreground/80')} />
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
        <div className={cn('shrink-0 border-t p-2', collapsed && 'px-1')}>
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
              <AvatarFallback className="bg-primary/15 text-xs font-semibold text-primary">{initials(user.name)}</AvatarFallback>
            </Avatar>
            {!collapsed ? (
              <span className="min-w-0 flex-1">
                <span className="block break-words text-xs font-medium leading-tight">{user.name}</span>
                <span className="block break-words text-xs leading-tight text-muted-foreground">{user.roleName}</span>
              </span>
            ) : null}
            {!collapsed ? <UserRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : null}
          </Link>
        </div>
      ) : null}
    </nav>
  );
}
