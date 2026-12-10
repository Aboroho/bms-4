import type { Metadata } from 'next';
import { History } from 'lucide-react';
import type { Prisma } from '@prisma/client';
import { requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime } from '@/lib/dates';

export const metadata: Metadata = { title: 'Activity' };

const PAGE_SIZE = 50;

const MODULES = ['orders', 'inventory', 'transfers', 'purchases', 'customers', 'payments', 'products', 'settings', 'users', 'roles', 'employees'];

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePermission('activity.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const activeModule = first('module');
  const overridesOnly = first('overrides') === '1';
  const page = Math.max(1, Number(first('page') || 1));

  const conditions: Prisma.ActivityLogWhereInput[] = [];
  if (activeModule) conditions.push({ module: activeModule });
  if (overridesOnly) conditions.push({ OR: [{ action: { contains: 'OVERRIDE' } }, { reason: { not: null } }] });
  if (q) {
    conditions.push({
      OR: [{ actorName: { contains: q } }, { entityRef: { contains: q } }, { action: { contains: q } }, { entityId: { contains: q } }],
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

  return (
    <div className="space-y-4">
      <PageHeader
        title="Activity"
        description="Append-only history of every important action: who did what, to which record, and why. Entries are never edited or deleted."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Activity' }]}
      />

      <FiltersBar>
        <form method="get" action="/activity" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Person, document no or action" className={`${filterInputClass()} ${filterWidthClass(240)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="module" className="text-xs font-medium text-muted-foreground">
              Module
            </label>
            <select id="module" name="module" defaultValue={activeModule} className={filterInputClass()}>
              <option value="">All</option>
              {MODULES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-1.5 pb-2 text-xs">
            <input type="checkbox" name="overrides" value="1" defaultChecked={overridesOnly} className="size-3.5 rounded border-input" />
            Only override / reasoned actions
          </label>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>

      {total === 0 ? (
        <EmptyState icon={History} title="Nothing recorded yet" description={q || activeModule ? 'Try a different filter.' : 'Actions appear here as soon as people start using the system.'} />
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {total} entr{total === 1 ? 'y' : 'ies'} · page {page} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}
          </p>
          <ol className="space-y-1.5">
            {rows.map((row) => (
              <li key={row.id} className="rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{row.module}</Badge>
                    <span className="text-sm font-medium">{row.action.replaceAll('_', ' ').toLowerCase()}</span>
                    {row.entityRef ? <span className="font-mono text-xs text-muted-foreground">{row.entityRef}</span> : null}
                    {row.isSystem ? <Badge variant="muted">System</Badge> : null}
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {row.actorName ?? 'System'} · {formatDateTime(row.createdAt)}
                  </span>
                </div>
                {row.reason ? <p className="mt-1 rounded bg-muted/40 px-2 py-1 text-xs">Reason: {row.reason}</p> : null}
                {row.beforeData || row.afterData ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] text-muted-foreground">Changed fields</summary>
                    <div className="mt-1 grid gap-1 sm:grid-cols-2">
                      {row.beforeData ? (
                        <pre className="max-h-32 overflow-auto rounded bg-muted/40 p-2 text-[10px]">{JSON.stringify(row.beforeData, null, 1)}</pre>
                      ) : null}
                      {row.afterData ? (
                        <pre className="max-h-32 overflow-auto rounded bg-muted/40 p-2 text-[10px]">{JSON.stringify(row.afterData, null, 1)}</pre>
                      ) : null}
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />
        </div>
      )}
    </div>
  );
}
