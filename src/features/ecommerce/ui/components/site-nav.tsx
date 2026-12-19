'use client';

import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import type { SiteDetail } from '@/features/ecommerce/ui/components/admin-shared';

/** Per-site section navigation (config, stores, payments, tracking, …). */
export function EcommerceSiteNav({ site, canManage, canKeys, canPlayground, canTracking, canAnalytics = false }: { site: Pick<SiteDetail, 'id' | 'name' | 'isActive'>; canManage: boolean; canKeys: boolean; canPlayground: boolean; canTracking: boolean; canAnalytics?: boolean }) {
  const base = `/ecommerce/${site.id}`;
  const links: Array<[string, string]> = [['Overview', base]];
  if (canManage) links.push(['Configuration', `${base}/config`], ['Delivery', `${base}/delivery`], ['Payments', `${base}/payments`], ['Stores', `${base}/stores`], ['Catalogue', `${base}/catalog`]);
  if (canKeys) links.push(['API keys', `${base}/keys`]);
  if (canPlayground) links.push(['Playground', `${base}/playground`]);
  if (canTracking) links.push(['Tracking', `${base}/tracking`]);
  if (canAnalytics) links.push(['Analytics', `${base}/analytics`]);
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2"><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge><span className="text-sm text-muted-foreground">{site.name}</span></div>
    <nav aria-label="Ecommerce site sections" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1"><div className="flex gap-1 rounded-xl border bg-muted/60 p-1">
      {links.map(([label, href]) => <Link key={href} href={href} className="shrink-0 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-card hover:text-foreground">{label}</Link>)}
    </div></nav>
  </div>;
}
