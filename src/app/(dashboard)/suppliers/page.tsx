import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Truck } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SupplierDialog } from '@/features/suppliers/components/supplier-dialog';
import { SupplierRowActions } from '@/features/suppliers/components/supplier-actions';
import { listSuppliers } from '@/features/suppliers/service';
import { formatPhone } from '@/lib/validation/phone';

export const metadata: Metadata = { title: 'Suppliers' };

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('suppliers.view');
  const canManage = user.isAdministrator || user.permissions.has('suppliers.manage');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = (first('status') || 'ALL') as 'ALL' | 'ACTIVE' | 'ARCHIVED';
  const rows = await listSuppliers({ q, status });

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
                <Button>
                  <Plus className="size-4" /> Add Supplier
                </Button>
              }
            />
          ) : undefined
        }
      />

      <FiltersBar>
        <form method="get" action="/suppliers" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Name, contact person or phone" className={`${filterInputClass()} ${filterWidthClass(260)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Status
            </label>
            <select id="status" name="status" defaultValue={status} className={filterInputClass()}>
              <option value="ALL">All suppliers</option>
              <option value="ACTIVE">Active</option>
              <option value="ARCHIVED">Archived</option>
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        emptyTitle={Boolean(q || (status && status !== 'ALL')) ? 'No suppliers match this view' : 'No suppliers yet'}
        emptyDescription={Boolean(q || (status && status !== 'ALL')) ? 'Nothing matches that search and status. Clear the filters to see every supplier.' : 'Add the businesses you buy stock from, then record purchases against them.'}
        emptyClearHref={Boolean(q || (status && status !== 'ALL')) ? '/suppliers' : null}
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
