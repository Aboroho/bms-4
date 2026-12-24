import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Badge } from '@/components/ui/badge';
import { Users } from 'lucide-react';
import { UserDialog } from '@/features/admin/ui/components/user-dialog';
import { listRoles, listStores, listUsers } from '@/features/admin/server';
import { formatDate, formatRelative } from '@/lib/dates';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Staff accounts' };

type UserRow = Awaited<ReturnType<typeof listUsers>>[number];

/** Per-store roles as a compact "Store: Role" list. */
function storeRoleSummary(row: UserRow): string {
  return row.storeRoleAssignments.map((entry) => `${entry.store?.name ?? entry.storeId}: ${entry.role.name}`).join(', ');
}

export default async function UsersPage() {
  const viewer = await requirePermission('users.manage');
  const [users, roles, stores] = await Promise.all([listUsers(), listRoles(), listStores()]);
  const globalRoleOptions = roles.filter((role) => role.scope === 'GLOBAL').map((role) => ({ id: role.id, name: role.name }));
  const storeRoleOptions = roles.filter((role) => role.scope === 'STORE').map((role) => ({ id: role.id, name: role.name }));
  const storeOptions = stores.map((store) => ({ id: store.id, name: store.name }));

  const editableUser = (row: UserRow) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    username: row.username,
    phone: row.phone,
    isSuperAdmin: row.isSuperAdmin,
    isActive: row.isActive,
    globalRoleId: row.globalRole?.id ?? null,
    storeRoles: row.storeRoleAssignments.map((entry) => ({ storeId: entry.storeId, roleId: entry.role.id })),
  });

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
      header: 'Roles',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          {row.isSuperAdmin ? <Badge variant="warning">Super Administrator</Badge> : null}
          {row.globalRole ? <span className="text-sm">{row.globalRole.name} (global)</span> : <span className="text-xs text-muted-foreground">No global role</span>}
        </div>
      ),
    },
    {
      key: 'stores',
      header: 'Store roles',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) =>
        row.isSuperAdmin ? (
          <span className="text-xs text-muted-foreground">All stores (Super Administrator)</span>
        ) : (
          <div className="space-y-0.5 text-xs text-muted-foreground">
            <span>{storeRoleSummary(row) || 'No stores assigned'}</span>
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
            globalRoles={globalRoleOptions}
            storeRoles={storeRoleOptions}
            stores={storeOptions}
            user={editableUser(row)}
            canGrantSuperAdmin={viewer.isSuperAdmin}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Staff accounts"
        description="Who can sign in and what they can do. Global roles cover business-wide permissions; store roles are granted one store at a time."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Users' }]}
        actions={
          <UserDialog mode="create" globalRoles={globalRoleOptions} storeRoles={storeRoleOptions} stores={storeOptions} canGrantSuperAdmin={viewer.isSuperAdmin} />
        }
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
              {row.isSuperAdmin ? <Badge variant="warning">Super Administrator</Badge> : null}
              <span className="font-medium text-foreground">{row.globalRole ? `${row.globalRole.name} (global)` : 'No global role'}</span>
              <span className="truncate">{storeRoleSummary(row) || 'No stores assigned'}</span>
            </div>
            <div className="flex flex-wrap gap-1 pt-1">
              <UserDialog
                mode="edit"
                globalRoles={globalRoleOptions}
                storeRoles={storeRoleOptions}
                stores={storeOptions}
                user={editableUser(row)}
                canGrantSuperAdmin={viewer.isSuperAdmin}
              />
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
