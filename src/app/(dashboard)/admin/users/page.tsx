import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Badge } from '@/components/ui/badge';
import { Users } from 'lucide-react';
import { ResetPasswordDialog, UserDialog } from '@/features/admin/ui/components//user-dialog';
import { listRoles, listStores, listUsers } from '@/features/admin/server';
import { formatDate, formatRelative } from '@/lib/dates';

export const metadata: Metadata = { title: 'Staff accounts' };

type UserRow = Awaited<ReturnType<typeof listUsers>>[number];

/** Resolves assignment ids to store names using the loaded store list. */
function storeNames(ids: string[], row: UserRow): string {
  const known = new Map(storesOf(row).map((entry) => [entry.id, entry.name]));
  return ids.map((id) => known.get(id) ?? id).join(', ');
}

function storesOf(row: UserRow): Array<{ id: string; name: string }> {
  return (row as unknown as { stores: Array<{ store: { id: string; name: string } }> }).stores.map((entry) => entry.store);
}

export default async function UsersPage() {
  const viewer = await requirePermission('users.manage');
  const [users, roles, stores] = await Promise.all([listUsers(), listRoles(), listStores()]);
  const roleOptions = roles.map((role) => ({ id: role.id, name: role.name, isAdministrator: role.isAdministrator }));
  const storeOptions = stores.map((store) => ({ id: store.id, name: store.name }));

  const columns: Column<UserRow>[] = [
    {
      key: 'person',
      header: 'Person',
      cell: (row) => (
        <div>
          <p className="text-sm font-medium">
            {row.name}
            {row.id === viewer.id ? <Badge variant="outline" className="ml-1.5">You</Badge> : null}
          </p>
          <p className="text-xs text-muted-foreground">
            {row.email} · <span className="font-mono">{row.username}</span>
          </p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-sm">{row.role.name}</span>
          {row.role.isAdministrator ? <Badge variant="warning">Admin</Badge> : null}
        </div>
      ),
    },
    {
      key: 'stores',
      header: 'Stores',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) =>
        row.role.isAdministrator || row.stores.length === 0 ? (
          <span className="text-xs text-muted-foreground">All stores (admin)</span>
        ) : (
          <div className="space-y-0.5 text-xs text-muted-foreground">
            <span>{row.stores.map((entry) => entry.store.name).join(', ') || '—'}</span>
            <span className="block">Order creation: {storeNames(row.orderStores.map((entry) => entry.storeId), row) || 'None'}</span>
            <span className="block">Stock visibility: {storeNames(row.stockViewStores.map((entry) => entry.storeId), row) || 'None'}</span>
          </div>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => (
        <div className="flex flex-wrap gap-1">
          <Badge variant={row.isActive ? 'success' : 'muted'}>{row.isActive ? 'Active' : 'Disabled'}</Badge>
          {row.mustChangePassword ? <Badge variant="warning">Must reset</Badge> : null}
        </div>
      ),
    },
    {
      key: 'lastLogin',
      header: 'Last sign-in',
      hideInCompact: true,
      hideOnMobile: true,
      cell: (row) => <span className="text-xs text-muted-foreground">{row.lastLoginAt ? formatRelative(row.lastLoginAt) : `never · joined ${formatDate(row.createdAt)}`}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      cell: (row) => (
        <div className="flex justify-end gap-1">
          <UserDialog
            mode="edit"
            roles={roleOptions}
            stores={storeOptions}
            user={{
              id: row.id,
              name: row.name,
              email: row.email,
              username: row.username,
              phone: row.phone,
              roleId: row.role.id,
              isActive: row.isActive,
              storeIds: row.stores.map((entry) => entry.store.id),
              orderStoreIds: row.orderStores.map((entry) => entry.storeId),
              stockViewStoreIds: row.stockViewStores.map((entry) => entry.storeId),
            }}
          />
          <ResetPasswordDialog userId={row.id} name={row.name} />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Staff accounts"
        description="Who can sign in and what they can do. Roles carry the permissions; store access decides which branch they see."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Users' }]}
        actions={<UserDialog mode="create" roles={roleOptions} stores={storeOptions} />}
      />
      <SectionTabs
        label="Administration sections"
        items={[
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
          { href: '/admin/employees', label: 'Employees' },
          { href: '/settings/general', label: 'Settings' },
        ]}
      />
      <DataTable
        columns={columns}
        rows={users}
        compact
        compactLabel={(row) => row.name}
        getRowKey={(row) => row.id}
        mobileCard={(row) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {row.name}
                  {row.id === viewer.id ? <Badge variant="outline" className="ml-1.5">You</Badge> : null}
                </p>
                <p className="truncate text-xs text-muted-foreground">{row.email}</p>
                <p className="font-mono text-xs text-muted-foreground">{row.username}</p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-1">
                <Badge variant={row.isActive ? 'success' : 'muted'}>{row.isActive ? 'Active' : 'Disabled'}</Badge>
                {row.mustChangePassword ? <Badge variant="warning">Reset</Badge> : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{row.role.name}</span>
              {row.role.isAdministrator ? <Badge variant="warning">Admin</Badge> : null}
              <span className="truncate">{row.stores.length === 0 ? 'All stores' : row.stores.map((entry) => entry.store.name).join(', ')}</span>
            </div>
            <div className="flex flex-wrap gap-1 pt-1">
              <UserDialog
                mode="edit"
                roles={roleOptions}
                stores={storeOptions}
                user={{
                  id: row.id,
                  name: row.name,
                  email: row.email,
                  username: row.username,
                  phone: row.phone,
                  roleId: row.role.id,
                  isActive: row.isActive,
                  storeIds: row.stores.map((entry) => entry.store.id),
                  orderStoreIds: row.orderStores.map((entry) => entry.storeId),
                  stockViewStoreIds: row.stockViewStores.map((entry) => entry.storeId),
                }}
              />
              <ResetPasswordDialog userId={row.id} name={row.name} />
            </div>
          </div>
        )}
        emptyTitle="No staff accounts"
        emptyDescription="Add the first person who needs to use the system."
        emptyIcon={Users}
      />
    </div>
  );
}
