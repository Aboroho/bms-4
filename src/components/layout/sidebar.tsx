'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Package2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { NavIcon } from '@/components/layout/nav-icon';
import type { NavGroup } from '@/features/auth/navigation';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export function SidebarNav({
  groups,
  collapsed,
  onNavigate,
  businessName,
}: {
  groups: NavGroup[];
  collapsed: boolean;
  onNavigate?: () => void;
  businessName: string;
}) {
  const pathname = usePathname();

  const isActive = (href: string, exact?: boolean) => {
    if (exact) return pathname === href;
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  return (
    <nav aria-label="Main navigation" className="flex h-full flex-col">
      <div className={cn('flex h-14 items-center gap-2 border-b px-4', collapsed && 'justify-center px-2')}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Package2 className="size-4" aria-hidden />
        </span>
        {!collapsed ? <span className="truncate text-sm font-semibold">{businessName}</span> : null}
      </div>
      <div className="scrollbar-thin flex-1 space-y-4 overflow-y-auto px-2 py-4">
        {groups.map((group) => (
          <div key={group.label}>
            {!collapsed ? <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{group.label}</p> : null}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active = isActive(item.href, item.exact);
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
                    {!collapsed ? <span className="truncate">{item.label}</span> : null}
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
    </nav>
  );
}
