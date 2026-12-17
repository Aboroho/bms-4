import type { Metadata } from 'next';
import { ChevronDown, History } from 'lucide-react';
import type { Prisma } from '@prisma/client';
import { getPermittedUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime } from '@/lib/dates';

export const metadata: Metadata = { title: 'Activity' };

const PAGE_SIZE = 50;

const MODULES = ['orders', 'inventory', 'transfers', 'purchases', 'customers', 'payments', 'products', 'settings', 'users', 'roles', 'employees'];

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed } = await getPermittedUser('activity.view');
  if (!allowed) {
    return (
      <div className="space-y-4">
        <PageHeader title="Activity" breadcrumbs={[{ label: 'Administration' }, { label: 'Activity' }]} />
        <EmptyState icon={History} title="No activity access" description="Ask an administrator to grant activity viewing permission." />
      </div>
    );
  }
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const activeModule = first('module');
  const overridesOnly = first('overrides') === '1';
  const page = Math.max(1, Number(first('page') || 1));

  const conditions: Prisma.ActivityLogWhereInput[] = [];
  if (activeModule) conditions.push({ module: activeModule });
  if (overridesOnly) conditions.push({ OR: [{ action: { contains: 'OVERRIDE', mode: 'insensitive' } }, { reason: { not: null } }] });
  if (q) {
    conditions.push({
      OR: [{ actorName: { contains: q, mode: 'insensitive' } }, { entityRef: { contains: q, mode: 'insensitive' } }, { action: { contains: q, mode: 'insensitive' } }, { entityId: { contains: q, mode: 'insensitive' } }],
    });
  }
  const where: Prisma.ActivityLogWhereInput = conditions.length > 0 ? { AND: conditions } : {};

  const [rows, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        actorName: true,
        isSystem: true,
        module: true,
        action: true,
        entityType: true,
        entityId: true,
        entityRef: true,
        reason: true,
        beforeData: true,
        afterData: true,
        createdAt: true,
      },
    }),
    prisma.activityLog.count({ where }),
  ]);

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (activeModule) search.set('module', activeModule);
    if (overridesOnly) search.set('overrides', '1');
    search.set('page', String(nextPage));
    return `/activity?${search.toString()}`;
  };

  const activeFilterCount = [activeModule, overridesOnly ? '1' : ''].filter(Boolean).length;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Activity"
        description="Append-only history of every important action: who did what, to which record, and why. Entries are never edited or deleted."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Activity' }]}
      />

      <ResponsiveFilters defaultHeight={0.58}
        action="/activity"
        activeCount={activeFilterCount}
        clearHref="/activity"
        title="Filter activity"
        description="Narrow the audit history by module or reasoned actions."
        search={
          <form method="get" action="/activity" className="flex w-full items-center gap-2">
            {activeModule ? <input type="hidden" name="module" value={activeModule} /> : null}
            {overridesOnly ? <input type="hidden" name="overrides" value="1" /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search activity</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search person, document no, or action…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Module">
          <select id="module" name="module" defaultValue={activeModule} className={`${filterInputClass()} w-full`}>
            <option value="">All modules</option>
            {MODULES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </FilterField>
        <label className="flex items-start gap-3 rounded-lg border bg-muted/20 p-3 text-sm">
          <input type="checkbox" name="overrides" value="1" defaultChecked={overridesOnly} className="mt-0.5 size-4 rounded border-input" />
          <span>
            <span className="font-medium">Only override / reasoned actions</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">Show entries where someone overrode a rule or recorded a reason.</span>
          </span>
        </label>
      </ResponsiveFilters>

      {total === 0 ? (
        <EmptyState icon={History} title="Nothing recorded yet" description={q || activeModule ? 'Try a different filter.' : 'Actions appear here as soon as people start using the system.'} />
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {total} entr{total === 1 ? 'y' : 'ies'} · page {page} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}
          </p>
          <ol className="space-y-1.5">
            {rows.map((row) => (
              <li key={row.id}>
                <details className="group rounded-2xl border border-border/80 bg-card shadow-sm shadow-foreground/[0.02] open:border-primary/25 open:shadow-md">
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-3 rounded-2xl p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="uppercase">{row.module}</Badge>
                        <span className="text-sm font-semibold capitalize">{row.action.replaceAll('_', ' ').toLowerCase()}</span>
                        {row.entityRef ? <span className="font-mono text-xs text-muted-foreground">{row.entityRef}</span> : null}
                        {row.isSystem ? <Badge variant="muted">System</Badge> : null}
                      </span>
                      <span className="mt-1.5 block text-xs text-muted-foreground">
                        {row.actorName ?? 'System'} · {formatDateTime(row.createdAt)}
                      </span>
                    </span>
                    <ChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                  </summary>
                  <div className="space-y-3 border-t border-border/70 px-4 py-3">
                    {row.reason ? <p className="rounded-xl border border-warning/20 bg-warning/[0.06] px-3 py-2 text-sm"><span className="font-semibold">Reason:</span> {row.reason}</p> : null}
                    {row.beforeData || row.afterData ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {row.beforeData ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Before</p>
                            <pre className="max-h-48 overflow-auto rounded-xl border bg-muted/40 p-3 text-[11px] leading-relaxed">{JSON.stringify(row.beforeData, null, 1)}</pre>
                          </div>
                        ) : null}
                        {row.afterData ? (
                          <div className="min-w-0 space-y-1">
                            <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">After</p>
                            <pre className="max-h-48 overflow-auto rounded-xl border bg-muted/40 p-3 text-[11px] leading-relaxed">{JSON.stringify(row.afterData, null, 1)}</pre>
                          </div>
                        ) : null}
                      </div>
                    ) : !row.reason ? <p className="text-sm text-muted-foreground">No additional context was recorded for this action.</p> : null}
                  </div>
                </details>
              </li>
            ))}
          </ol>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />
        </div>
      )}
    </div>
  );
}
