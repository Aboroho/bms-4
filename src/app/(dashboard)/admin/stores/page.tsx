import type { Metadata } from 'next';
import Link from 'next/link';

import { searchParamsRecordToURLSearchParams, urlWithQuery } from '@/lib/url-params';
import { Store as StoreIcon } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Badge } from '@/components/ui/badge';
import { StoreDialog } from '@/features/admin/ui/components/store-dialog';
import { StoreRowActions, type ManagedStoreRowView } from '@/features/admin/ui/components/store-row-actions';
import { listManagedStores, type ManagedStoreRow } from '@/features/admin/server';
import { requirePermission } from '@/lib/auth/authorize';
import { formatDate } from '@/lib/dates';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Store Management' };

type ViewKey = 'active' | 'inactive' | 'deleted';

const VIEW_LABELS: Record<ViewKey, string> = { active: 'Active', inactive: 'Inactive', deleted: 'Deleted' };

/**
 * Store Management (Administration).
 *
 * Three lifecycle views over the one Store model — operational, disabled and
 * soft-deleted stores. The page and every action behind it require the GLOBAL
 * `stores.manage` permission; the server commands enforce it again.
 */
export default async function StoresAdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requirePermission('stores.manage');
  const params = await searchParams;
  const rawView = Array.isArray(params.view) ? params.view[0] : params.view;
  const view: ViewKey = rawView === 'inactive' || rawView === 'deleted' ? rawView : 'active';
  /*
   * View hrefs keep every other query parameter (the view tab is view state of
   * this page) and the Links REPLACE the current history entry instead of
   * pushing one. The established shape stays: the active view has no `view`
   * parameter at all, so `/admin/stores` remains the canonical active URL.
   */
  const viewParams = searchParamsRecordToURLSearchParams(params);
  viewParams.delete('view');
  const viewHref = (key: ViewKey) => {
    const search = new URLSearchParams(viewParams);
    if (key !== 'active') search.set('view', key);
    return urlWithQuery('/admin/stores', search);
  };
  const stores = await listManagedStores(viewer);

  const rows: ManagedStoreRow[] = stores[view];
  const counts: Record<ViewKey, number> = {
    active: stores.active.length,
    inactive: stores.inactive.length,
    deleted: stores.deleted.length,
  };

  const columns: Column<ManagedStoreRow>[] = [
    {
      key: 'store',
      header: 'Store',
      cell: (row) => (
        <div>
          <p className="text-sm font-medium">{row.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      cell: (row) => <Badge variant="outline">{row.type === 'WAREHOUSE' ? 'Warehouse' : 'Store'}</Badge>,
    },
    {
      key: 'contact',
      header: 'Contact',
      hideOnMobile: true,
      cell: (row) => (
        <div className="text-xs text-muted-foreground">
          {row.phone ? <p className="tabular-nums">{row.phone}</p> : null}
          {row.address ? <p className="max-w-[22rem] truncate">{row.address}</p> : null}
          {!row.phone && !row.address ? <p>—</p> : null}
        </div>
      ),
    },
    {
      key: 'delivery',
      header: 'Delivery charge',
      align: 'right',
      hideOnMobile: true,
      cell: (row) => <span className="text-sm tabular-nums">{row.defaultDeliveryCharge}</span>,
    },
    {
      key: 'assignments',
      header: 'Assignments',
      align: 'right',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => <span className="text-sm tabular-nums">{row.userAssignmentCount}</span>,
    },
    ...(view === 'deleted'
      ? [{
          key: 'deleted',
          header: 'Deleted',
          hideOnMobile: true,
          cell: (row: ManagedStoreRow) => (
            <div className="text-xs text-muted-foreground">
              <p>{row.deletedAt ? formatDate(row.deletedAt) : '—'}</p>
              {row.deletedByName ? <p>by {row.deletedByName}</p> : null}
            </div>
          ),
        } as Column<ManagedStoreRow>]
      : []),
    {
      key: 'status',
      header: 'Status',
      cell: () => (
        view === 'active' ? <Badge variant="success">Active</Badge>
        : view === 'inactive' ? <Badge variant="muted">Inactive</Badge>
        : <Badge variant="destructive">Deleted</Badge>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      interactive: true,
      cell: (row) => (
        <StoreRowActions
          store={{
            id: row.id,
            name: row.name,
            code: row.code,
            type: row.type,
            address: row.address,
            phone: row.phone,
            defaultDeliveryCharge: row.defaultDeliveryCharge,
            isActive: row.isActive,
            state: row.state,
            deletedByName: row.deletedByName,
            userAssignmentCount: row.userAssignmentCount,
          } satisfies ManagedStoreRowView}
        />
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Store Management"
        description="Create and edit stores, control which are operational, and manage the deletion lifecycle. An active store must be deactivated before it can be deleted; deleted stores keep every record until they are restored or permanently deleted."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Store Management' }]}
        actions={<StoreDialog mode="create" />}
      />
      <SectionTabs
        label="Administration sections"
        items={[
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
          { href: '/admin/employees', label: 'Employees' },
          { href: '/admin/stores', label: 'Stores' },
          { href: '/settings/general', label: 'Settings' },
        ]}
      />
      <nav aria-label="Store views" className="flex gap-1 overflow-x-auto pb-1">
        {(Object.keys(VIEW_LABELS) as ViewKey[]).map((key) => (
          <Link
            key={key}
            href={viewHref(key)}
            replace
            scroll={false}
            aria-current={view === key ? 'page' : undefined}
            className={cn(
              'shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
              view === key ? 'bg-card text-primary shadow-sm ring-1 ring-border/70' : 'text-muted-foreground hover:bg-card/60 hover:text-foreground',
            )}
          >
            {VIEW_LABELS[key]} <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-xs tabular-nums">{counts[key]}</span>
          </Link>
        ))}
      </nav>
      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row: ManagedStoreRow) => `${row.name} · ${row.code}`}
        getRowKey={(row: ManagedStoreRow) => row.id}
        emptyIcon={StoreIcon}
        emptyTitle={view === 'active' ? 'No active stores' : view === 'inactive' ? 'No inactive stores' : 'No deleted stores'}
        emptyDescription={
          view === 'active'
            ? 'Create a store to start taking orders, stock and transfers.'
            : view === 'inactive'
              ? 'Deactivated and restored stores appear here until they are activated again.'
              : 'Stores moved to Deleted appear here. They keep all of their records until restored or permanently deleted.'
        }
        mobileCard={(row: ManagedStoreRow) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{row.name}</p>
                <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
              </div>
              {view === 'active' ? <Badge variant="success">Active</Badge> : view === 'inactive' ? <Badge variant="muted">Inactive</Badge> : <Badge variant="destructive">Deleted</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              {row.type === 'WAREHOUSE' ? 'Warehouse' : 'Store'} · Delivery charge {row.defaultDeliveryCharge} · {row.userAssignmentCount} assignment(s)
            </p>
            <div className="flex justify-end">
              <StoreRowActions
                store={{
                  id: row.id,
                  name: row.name,
                  code: row.code,
                  type: row.type,
                  address: row.address,
                  phone: row.phone,
                  defaultDeliveryCharge: row.defaultDeliveryCharge,
                  isActive: row.isActive,
                  state: row.state,
                  deletedByName: row.deletedByName,
                  userAssignmentCount: row.userAssignmentCount,
                } satisfies ManagedStoreRowView}
              />
            </div>
          </div>
        )}
      />
    </div>
  );
}
