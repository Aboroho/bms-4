'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { reportsByCategory } from '@/features/reports/domain/report-catalogue';

/**
 * The report picker: a left list on desktop, a dropdown on mobile (spec 3).
 * It is a plain set of links so the current report is always in the URL.
 */
export function ReportNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const active = searchParams.get('report') ?? 'sales-by-date';
  const groups = reportsByCategory();
  const activeReport = groups.flatMap((group) => group.reports).find((report) => report.slug === active);
  // Preserve the range when switching reports — comparing reports over the same
  // window is the whole point of the sidebar.
  const keep = new URLSearchParams();
  for (const key of ['preset', 'from', 'to']) {
    const value = searchParams.get(key);
    if (value) keep.set(key, value);
  }
  const hrefFor = (slug: string) => {
    const params = new URLSearchParams(keep);
    return `/reports?report=${slug}&${params.toString()}`;
  };

  return (
    <>
      <div className="sm:hidden">
        <details className="group rounded-xl border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-3 text-sm font-medium">
            <span>
              <span className="text-muted-foreground">Report: </span>
              {activeReport?.title ?? 'Sales by date'}
            </span>
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="max-h-80 overflow-y-auto border-t p-1">
            {groups.map((group) => (
              <div key={group.category} className="py-1">
                <p className="px-2 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{group.category}</p>
                {group.reports.map((report) => (
                  <Link
                    key={report.slug}
                    href={hrefFor(report.slug)}
                    /* Same-page content switch: replace the entry, keep the scroll. */
                    replace
                    scroll={false}
                    className={cn('flex items-center rounded px-2 py-2 text-sm', report.slug === active ? 'bg-primary/10 font-medium text-primary' : 'hover:bg-muted')}
                  >
                    {report.title}
                  </Link>
                ))}
              </div>
            ))}
          </div>
        </details>
      </div>

      <nav className="hidden sm:block" aria-label="Reports">
        <div className="space-y-4">
          {groups.map((group) => (
            <div key={group.category}>
              <p className="mb-1 px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{group.category}</p>
              <ul className="space-y-0.5">
                {group.reports.map((report) => {
                  const isActive = report.slug === active;
                  return (
                    <li key={report.slug}>
                      <Link
                        href={hrefFor(report.slug)}
                        /* Same-page content switch: replace the entry, keep the scroll. */
                        replace
                        scroll={false}
                        aria-current={isActive ? 'page' : undefined}
                        className={cn(
                          'block rounded-md px-2 py-1.5 text-sm transition-colors',
                          isActive ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        {report.title}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </nav>
      <span className="hidden" data-path={pathname} />
    </>
  );
}
