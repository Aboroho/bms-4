'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Badge } from '@/components/ui/badge';

/** Dedicated Ecommerce CMS navigation — one site, one dashboard (§2). */
export function CmsNav({ site }: { site: { id: string; name: string; slug: string; isActive: boolean } }) {
  const pathname = usePathname();
  const base = `/cms/${site.id}`;
  const links: Array<[string, string]> = [
    ['Overview', base],
    ['General', `${base}/general`],
    ['Catalogue', `${base}/catalogue`],
    ['Stores & inventory', `${base}/stores`],
    ['Delivery', `${base}/delivery`],
    ['Payments', `${base}/payments`],
    ['Pages & banners', `${base}/content`],
    ['Reviews', `${base}/reviews`],
    ['Customers', `${base}/customers`],
    ['API & integrations', `${base}/api`],
  ];
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge>
      <span className="text-sm text-muted-foreground">/{site.slug}</span>
    </div>
    <nav aria-label="Ecommerce CMS sections" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
      <div className="flex gap-1 rounded-xl border bg-muted/60 p-1">
        {links.map(([label, href]) => {
          const active = pathname === href;
          return <Link key={href} href={href} aria-current={active ? 'page' : undefined} className={`shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition ${active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:bg-card hover:text-foreground'}`}>{label}</Link>;
        })}
      </div>
    </nav>
  </div>;
}
