import type { Metadata } from 'next';
import { IdCard } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Badge } from '@/components/ui/badge';
import { EmployeeDialog } from '@/features/admin/ui/components//employee-dialog';
import { listEmployees, listUsers } from '@/features/admin/server';
import { formatDate } from '@/lib/dates';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Employees' };

type EmployeeRow = Awaited<ReturnType<typeof listEmployees>>[number];

export default async function EmployeesPage() {
  await requirePermission('employees.manage');
  const [employees, users] = await Promise.all([listEmployees(), listUsers()]);
  const userOptions = users.map((user) => ({ id: user.id, name: user.name, email: user.email }));

  const columns: Column<EmployeeRow>[] = [
    {
      key: 'name',
      header: 'Employee',
      cell: (row) => (
        <div>
          <p className="text-sm font-medium">{row.name}</p>
          <p className="text-xs text-muted-foreground">{row.designation ?? 'No designation'}</p>
        </div>
      ),
    },
    {
      key: 'contact',
      header: 'Contact',
      cell: (row) => (
        <div className="text-xs text-muted-foreground">
          {row.phone ? <p className="tabular-nums">{row.phone}</p> : null}
          {row.email ? <p>{row.email}</p> : null}
          {!row.phone && !row.email ? <p>—</p> : null}
        </div>
      ),
    },
    {
      key: 'joined',
      header: 'Joined',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => <span className="text-xs text-muted-foreground">{row.joinDate ? formatDate(row.joinDate) : '—'}</span>,
    },
    {
      key: 'login',
      header: 'Login',
      hideInCompact: true,
      hideOnMobile: true,
      cell: (row) => (row.user ? <span className="font-mono text-xs">{row.user.username}</span> : <span className="text-xs text-muted-foreground">No login</span>),
    },
    { key: 'status', header: 'Status', cell: (row) => <Badge variant={row.isActive ? 'success' : 'muted'}>{row.isActive ? 'Active' : 'Former'}</Badge> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (row) => (
        <div>
          <EmployeeDialog
            mode="edit"
            users={userOptions}
            employee={{
              id: row.id,
              name: row.name,
              phone: row.phone,
              email: row.email,
              address: row.address,
              designation: row.designation,
              joinDate: row.joinDate ? row.joinDate.toISOString().slice(0, 10) : null,
              isActive: row.isActive,
              userId: row.userId,
            }}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Employees"
        description="The people who work here. A login is optional — an employee record can exist before (or without) one."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Employees' }]}
        actions={<EmployeeDialog mode="create" users={userOptions} />}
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
        rows={employees}
        compact
        compactLabel={(row) => row.name}
        getRowKey={(row) => row.id}
        mobileCard={(row) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{row.name}</p>
                <p className="text-xs text-muted-foreground">{row.designation ?? 'No designation'}</p>
              </div>
              <Badge variant={row.isActive ? 'success' : 'muted'} className="shrink-0">{row.isActive ? 'Active' : 'Former'}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {row.phone ? <span className="tabular-nums">{row.phone}</span> : null}
              {row.email ? <span className="truncate">{row.email}</span> : null}
              {row.user ? <span className="font-mono">@{row.user.username}</span> : <span>No login</span>}
            </div>
            <div className="pt-1">
              <EmployeeDialog
                mode="edit"
                users={userOptions}
                employee={{
                  id: row.id,
                  name: row.name,
                  phone: row.phone,
                  email: row.email,
                  address: row.address,
                  designation: row.designation,
                  joinDate: row.joinDate ? row.joinDate.toISOString().slice(0, 10) : null,
                  isActive: row.isActive,
                  userId: row.userId,
                }}
              />
            </div>
          </div>
        )}
        emptyTitle="No employees yet"
        emptyDescription="Add the team so shifts, logins and payroll references have somewhere to point."
        emptyIcon={IdCard}
      />
    </div>
  );
}
