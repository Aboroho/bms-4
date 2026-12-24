'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity, BarChart3, CreditCard, FileText, LayoutDashboard, Package, Plug, Search, Settings, Star, Store, Terminal, Truck, Users,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EcommerceSiteNavItem } from './site-nav-config';

const ICONS: Record<string, LucideIcon> = {
  'layout-dashboard': LayoutDashboard,
  settings: Settings,
  package: Package,
  store: Store,
  truck: Truck,
  'credit-card': CreditCard,
  'file-text': FileText,
  search: Search,
  star: Star,
  users: Users,
  plug: Plug,
  activity: Activity,
  'bar-chart': BarChart3,
  terminal: Terminal,
};

/**
 * Navigation of the site dashboard. Every entry stays inside the selected site
 * — there is no link to another site, to a global store selector or to the
 * wider BMS navigation.
 */
export function SiteDashboardNav({ basePath, items }: { siteId: string; basePath: string; items: EcommerceSiteNavItem[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Site sections" className="flex gap-1 overflow-x-auto pb-1 lg:sticky lg:top-20 lg:flex-col lg:overflow-visible lg:pb-0">
      {items.map((item) => {
        const href = item.segment ? `${basePath}/${item.segment}` : basePath;
        const active = item.segment ? pathname === href || pathname.startsWith(`${href}/`) : pathname === basePath;
        const Icon = ICONS[item.icon] ?? LayoutDashboard;
        return (
          <Link
            key={item.label}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'inline-flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
              active ? 'bg-primary text-primary-foreground font-medium' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" /><span className="whitespace-nowrap">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
