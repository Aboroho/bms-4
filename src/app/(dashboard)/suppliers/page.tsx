import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Truck } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SupplierDialog } from '@/features/suppliers/ui/components//supplier-dialog';
import { SupplierRowActions } from '@/features/suppliers/ui/components//supplier-actions';
import { listSuppliers } from '@/features/suppliers/server';
import { formatPhone } from '@/lib/validation/phone';
import { can, requirePermission } from '@/lib/auth/authorize';
import { canAny } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Suppliers' };

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('suppliers.view');
  const canManage = user.isSuperAdmin || canAny(user, 'suppliers.create', 'suppliers.edit');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = (first('status') || 'ALL') as 'ALL' | 'ACTIVE' | 'ARCHIVED';
  const rows = await listSuppliers({ q, status });
  const hasFilters = Boolean(q || (status && status !== 'ALL'));
  const activeFilterCount = [status !== 'ALL' ? status : ''].filter(Boolean).length;

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'name',
      header: 'Supplier',
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{row.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
        </div>
      ),
    },
    { key: 'contact', header: 'Contact person', cell: (row) => <span className="text-sm">{row.contactPerson ?? '—'}</span> },
    { key: 'phone', header: 'Phone', cell: (row) => <span className="tabular-nums">{row.phone ? formatPhone(row.phone) : '—'}</span> },
    {
      key: 'address',
      header: 'Address',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => <span className="line-clamp-2 text-sm text-muted-foreground">{row.address ?? '—'}</span>,
    },
    {
      key: 'purchases',
      header: 'Purchases',
      align: 'right',
      cell: (row) => (
        <Link href={`/purchases?supplierId=${row.id}`} className="tabular-nums underline-offset-2 hover:underline">
          {row.purchaseCount}
        </Link>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => <Badge variant={row.isActive ? 'success' : 'muted'}>{row.isActive ? 'Active' : 'Archived'}</Badge>,
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right' as const,
            cell: (row: (typeof rows)[number]) => (
              <div className="flex items-center justify-end gap-1">
                <SupplierDialog
                  initial={{
                    id: row.id,
                    name: row.name,
                    contactPerson: row.contactPerson ?? '',
                    phone: row.phone ?? '',
                    email: row.email ?? '',
                    address: row.address ?? '',
                    note: row.note ?? '',
                    isActive: row.isActive,
                  }}
                  trigger={
                    <Button variant="soft" size="sm">
                      Edit
                    </Button>
                  }
                />
                <SupplierRowActions supplier={row} />
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Suppliers"
        description="The supplier directory behind purchases. Purchases keep a copy of these details, so later edits never rewrite history."
        breadcrumbs={[{ label: 'Purchases', href: '/purchases' }, { label: 'Suppliers' }]}
        actions={
          canManage ? (
            <SupplierDialog
              trigger={
                <>
                  <Button className="hidden md:inline-flex">
                    <Plus className="size-4" /> Add Supplier
                  </Button>
                  <MobileCreateFabButton label="Add supplier" />
                </>
              }
            />
          ) : undefined
        }
      />

      <ResponsiveFilters defaultHeight={0.52}
        action="/suppliers"
        activeCount={activeFilterCount}
        clearHref="/suppliers"
        title="Filter suppliers"
        description="Find suppliers by status."
        search={
          <form method="get" action="/suppliers" className="flex w-full items-center gap-2">
            {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search suppliers</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search name, contact, or phone…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Status">
          <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
            <option value="ALL">All suppliers</option>
            <option value="ACTIVE">Active</option>
            <option value="ARCHIVED">Archived</option>
          </select>
        </FilterField>
      </ResponsiveFilters>

      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.name}
        getRowKey={(row) => row.id}
        mobileCard={(row) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{row.name}</p>
                <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
              </div>
              <Badge variant={row.isActive ? 'success' : 'muted'} className="shrink-0">{row.isActive ? 'Active' : 'Archived'}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {row.contactPerson ? <span>{row.contactPerson}</span> : null}
              {row.phone ? <span className="tabular-nums">{formatPhone(row.phone)}</span> : null}
              <span className="ml-auto tabular-nums">{row.purchaseCount} purchase{row.purchaseCount === 1 ? '' : 's'}</span>
            </div>
            {canManage ? (
              <div className="flex items-center gap-2 pt-1">
                <SupplierDialog
                  initial={{
                    id: row.id,
                    name: row.name,
                    contactPerson: row.contactPerson ?? '',
                    phone: row.phone ?? '',
                    email: row.email ?? '',
                    address: row.address ?? '',
                    note: row.note ?? '',
                    isActive: row.isActive,
                  }}
                  trigger={<Button variant="soft" size="sm">Edit</Button>}
                />
                <SupplierRowActions supplier={row} />
              </div>
            ) : null}
          </div>
        )}
        emptyTitle={hasFilters ? 'No suppliers match this view' : 'No suppliers yet'}
        emptyDescription={hasFilters ? 'Nothing matches that search and status. Clear the filters to see every supplier.' : 'Add the businesses you buy stock from, then record purchases against them.'}
        emptyClearHref={hasFilters ? '/suppliers' : null}
        emptyIcon={Truck}
        emptyAction={
          canManage ? (
            <SupplierDialog
              trigger={
                <Button size="sm">
                  <Plus className="size-4" /> Add supplier
                </Button>
              }
            />
          ) : undefined
        }
      />

      <p className="text-xs text-muted-foreground">
        A supplier with purchase history can only be archived; one with no history can be deleted. Archived suppliers stay on existing
        purchases but are not offered on new ones.
      </p>
    </div>
  );
}
