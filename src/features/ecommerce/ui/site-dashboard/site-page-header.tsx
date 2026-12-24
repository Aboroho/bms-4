import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

/**
 * The standard heading of every site-dashboard page. Keeping this in one place
 * is what makes the fourteen consolidated pages read as a single product
 * rather than as two merged legacy dashboards.
 */
export function SitePageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {description ? <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p> : null}
    </div>
    {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
  </div>;
}

/** A short breadcrumb used where a page links into a submodule. */
export function SitePageCrumbs({ items }: { items: Array<{ label: string; href?: string }> }) {
  return <nav aria-label="Breadcrumb" className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
    {items.map((item, index) => <span key={item.label} className="inline-flex items-center gap-1">
      {index > 0 ? <ChevronRight className="size-3" /> : null}
      {item.href ? <Link className="hover:text-foreground hover:underline" href={item.href}>{item.label}</Link> : <span className="text-foreground">{item.label}</span>}
    </span>)}
  </nav>;
}
